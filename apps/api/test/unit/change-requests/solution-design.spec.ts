// `solution_design` — the gate rules, the renderers at both depths and on the
// degrade path, and the LSP obligation that every canned payload survives its
// own gate. Pure functions with hand-built fixtures: no ports, no worktree,
// no model.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type {
  SessionEventBody,
  SessionToolContext,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type {
  DesignDraftView,
  DesignGateContext,
} from '../../../src/change-requests/core/activities/solution-design/gate.js';
import {
  citedPaths,
  collectCitations,
  designGateFindings,
  designGateReason,
  withRecordedDecisions,
} from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { renderDesignDocs } from '../../../src/change-requests/core/activities/solution-design/renderers.js';
import type {
  ContradictionFlag,
  RecordDesignDecisionInput,
  SubmitDesignInput,
} from '../../../src/change-requests/core/activities/solution-design/schema.js';
// The fixtures are whole designs from before the split — stored ones (design-levels-adoption 5.2):
// they carry the interface changes, analyses and verification the submit schema no longer has,
// and are read as a stored design is. The submit schema is the stored one less those fields.
import {
  storedSubmitDesignSchema,
  submitDesignSchema,
} from '../../../src/change-requests/core/activities/solution-design/schema.js';
import {
  advertisedDesignSchema,
  fileDesignSchema,
  normaliseDesign,
} from '../../../src/change-requests/core/activities/solution-design/server-filled.js';
import { DesignSessionState } from '../../../src/change-requests/core/activities/solution-design/state.js';
import {
  buildSolutionDesignTools,
  SOLUTION_DESIGN_CONTRACT_ID,
} from '../../../src/change-requests/core/activities/solution-design/tools.js';
import { FakeAskJudge } from '../../../src/change-requests/core/ports/__fakes__/FakeAskJudge.js';
import {
  getArtifactPersister,
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import type {
  ActivityHost,
  ContractScenario,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  createEngine,
  createFinalizeHost,
  gateSubmit,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  emptyValidationRecord,
  withReadyQuestions,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../src/logger.js';
import { matchSection, sectionsOf } from '../../../src/shared/core/domain/citation/sections.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// ── fixtures ───────────────────────────────────────────────────────────────

const MUST_COVER = 'How subtraction is exposed';
const MUST_COVER_POINT = { id: 'C1', point: MUST_COVER };

// The gate reads the run's draft live, so a fixture supplies the two
// accessors rather than two arrays (gate.ts, `DesignDraftView`).
function draftOf(
  over: { decisions?: RecordDesignDecisionInput[]; contradictionFlags?: ContradictionFlag[] } = {},
): DesignDraftView {
  return {
    decisions: () => over.decisions ?? [],
    contradictionFlags: () => over.contradictionFlags ?? [],
  };
}

function ctx(over: Partial<DesignGateContext> = {}): DesignGateContext {
  return {
    triage: { depth: 'full', mustCover: [MUST_COVER_POINT], requiredAnalyses: ['failure_modes'] },
    requirementIds: ['R1', 'R2'],
    draft: draftOf(),
    listing: null,
    knownDecisionMemoryIds: ['dm-9-queue-over-cron'],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    // No map by default: a repository without policy files skips every area
    // rule, so the baseline fixture stays about everything else.
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
    ...over,
  };
}

const CITATION = {
  path: 'src/index.js',
  line: 3,
  justification: 'Dispatches the arithmetic operation by name.',
};

const DECISION = {
  id: 'dd-1',
  slug: 'reuse-formatter',
  title: 'Reuse the formatter',
  context: 'Two formatters would drift.',
  decision: 'Reuse the existing formatter.',
  consequences: 'Both operations print identically.',
  reversibility: 'one_way',
  areas: [],
  tags: [],
  derivedRequirements: [
    {
      id: 'D1',
      statement: ['Everything renders through the formatter.'],
      rationale: 'Or it drifts.',
    },
  ],
};

// The high-level design every new submission carries (rule 14): one change
// map naming the one component by its key.
const HIGH_LEVEL = {
  profile: { shape: 'behaviour', scale: 'small' },
  headline: 'Subtraction is dispatched by the entry point beside the existing operation.',
  views: [
    {
      kind: 'change_map',
      title: 'The entry point',
      why: 'Subtraction joins the dispatch callers already use.',
      components: [{ key: 'P1', change: 'changed' }],
      links: [],
    },
  ],
};

const BASE_FULL: Record<string, unknown> = {
  depth: 'full',
  context: ['The library exposes one operation; the request adds a second.'],
  goals: ['Expose subtraction'],
  nonGoals: [],
  approach: {
    summary: ['Register the new operation beside the existing one.'],
    narrative: 'The entry point already dispatches by name, so the new operation joins it there.',
    diagrams: [],
  },
  components: [
    {
      key: 'P1',
      name: 'Entry point',
      kind: 'api',
      change: 'modified',
      responsibility: ['Dispatch the named operation.'],
      satisfies: ['R1', 'D1'],
      citations: [CITATION],
    },
  ],
  highLevel: HIGH_LEVEL,
  interfaceChanges: [],
  dataModelChanges: [],
  decisions: [DECISION],
  derivedRequirements: [
    {
      id: 'D1',
      statement: ['Everything renders through the formatter.'],
      rationale: 'Or it drifts.',
      fromDecisionId: 'dd-1',
    },
  ],
  alternatives: [
    {
      id: 'alt-0',
      title: 'Do nothing',
      isDoNothing: true,
      approach: ['Leave callers to compute subtraction themselves, exactly as they do today.'],
      tradeoffs: { pros: ['Nothing to ship'], cons: ['Every caller repeats the arithmetic'] },
      whyRejected: ['The duplication is what the request exists to remove.'],
    },
    {
      id: 'alt-1',
      title: 'Beside the existing operation',
      isDoNothing: false,
      approach: ['Register subtraction in the same entry point and reuse the shared formatter.'],
      tradeoffs: { pros: ['One dispatch path'], cons: ['The operations share a formatter'] },
      whyRejected: ['Not rejected — this is the recommendation.'],
    },
    {
      id: 'alt-2',
      title: 'A module per operation',
      isDoNothing: false,
      approach: ['Give subtraction its own module and its own formatter, imported directly.'],
      tradeoffs: { pros: ['They evolve apart'], cons: ['Two printing paths drift'] },
      whyRejected: ['Two printing paths is the drift the shared formatter prevents.'],
    },
  ],
  analyses: {
    failureMatrix: [
      {
        dependency: 'formatter',
        mode: 'timeout',
        behavior: 'Pure in-process function; it cannot time out.',
        resolution: { kind: 'mitigation', text: 'No remote call.' },
      },
      {
        dependency: 'formatter',
        mode: 'error',
        behavior: 'The error propagates unchanged.',
        resolution: { kind: 'accepted_risk', riskId: 'RISK-1' },
      },
      {
        dependency: 'formatter',
        mode: 'partial_failure',
        behavior: 'Formatting is all or nothing.',
        resolution: { kind: 'derived_requirement', requirementId: 'D1' },
      },
    ],
  },
  risks: [
    {
      id: 'RISK-1',
      risk: 'Formatting errors now surface from two operations.',
      severity: 'low',
      accepted: true,
      owner: 'design',
      trigger: 'A caller reports an unformatted result.',
    },
  ],
  assumptions: {
    none: false,
    items: [{ assumption: 'Subtraction prints like addition.' }],
  },
  verification: [
    {
      requirementId: 'R1',
      method: 'test',
      shape: 'example',
      strategy: 'A test asserts the subtraction result.',
    },
    {
      requirementId: 'D1',
      method: 'inspection',
      shape: 'invariant',
      strategy: 'No operation builds its own output string.',
    },
  ],
  openQuestions: [],
  notAddressed: [{ id: 'R2', reason: 'The printed wording is unchanged.' }],
  mustCoverEcho: [{ item: MUST_COVER, where: 'design.md#components' }],
};

function payload(over: Record<string, unknown> = {}): SubmitDesignInput {
  return storedSubmitDesignSchema.parse({ ...BASE_FULL, ...over });
}

// The baseline every rule test perturbs: it must be accepted, or a "rejects"
// assertion below could be passing for the wrong reason.
it('accepts the baseline fixture', () => {
  expect(designGateReason(payload(), ctx())).toBeNull();
});

// ── one denial carries every finding ───────────────────────────────────────
// A gate that stopped at the first failing rule cost a headless architect
// eight full resubmits. Every rule is asked; the denial numbers them all.

describe('one round', () => {
  it('reports every failing rule in one denial, numbered', () => {
    const reason = designGateReason(
      // Three independent violations: depth, an un-echoed obligation, and a
      // satisfied requirement with no verification entry.
      payload({ mustCoverEcho: [], verification: [] }),
      ctx({ triage: triage({ depth: 'minimal' }) }),
    );
    expect(reason).toMatch(
      /^This submission fails 3 checks\. Fix ALL of them, then re-submit once:/,
    );
    expect(reason).toMatch(/\n1\. depth 'full' does not match the triage verdict 'minimal'/);
    expect(reason).toMatch(/\n2\. The triage demanded these decision points/);
    expect(reason).toMatch(/\n3\. R1, D1 are satisfied by a component with no verification entry/);
  });

  it('returns a single finding bare, in its own voice', () => {
    const reason = designGateReason(payload({ verification: [] }), ctx());
    expect(reason).toMatch(/^R1, D1 are satisfied/);
    expect(reason).not.toMatch(/checks\./);
  });
});

// ── rule 1 — depth echo ────────────────────────────────────────────────────

describe('rule 1 — depth echo', () => {
  it('accepts a payload at the depth the triage demanded', () => {
    expect(designGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a design that downgrades its own ceremony', () => {
    const reason = designGateReason(payload(), ctx({ triage: triage({ depth: 'minimal' }) }));
    expect(reason).toMatch(/does not match the triage verdict 'minimal'/);
  });
});

function triage(over: Partial<DesignGateContext['triage']> = {}): DesignGateContext['triage'] {
  return {
    depth: 'full',
    mustCover: [MUST_COVER_POINT],
    requiredAnalyses: ['failure_modes'],
    ...over,
  };
}

// ── rule 2 — coverage ──────────────────────────────────────────────────────

describe('rule 2 — coverage', () => {
  it('cannot check membership when nothing upstream recorded a requirement set', () => {
    // A degraded intake, or a pipeline running without one. Skipping the
    // membership half beats rejecting: "we failed to look" is not evidence
    // the design invented an id.
    const p = payload();
    expect(designGateReason(p, ctx({ requirementIds: [] }))).toBeNull();
  });

  it('accepts a universe fully split between satisfied and notAddressed', () => {
    expect(designGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a requirement neither satisfied nor explicitly dropped', () => {
    const reason = designGateReason(payload({ notAddressed: [] }), ctx());
    expect(reason).toMatch(/R2 is neither satisfied by a component nor in notAddressed/);
  });

  it('rejects an id that is both satisfied and notAddressed', () => {
    const reason = designGateReason(
      payload({
        notAddressed: [
          { id: 'R1', reason: 'also dropped' },
          { id: 'R2', reason: 'unchanged' },
        ],
      }),
      ctx(),
    );
    expect(reason).toMatch(/R1 .*both satisfied/);
  });

  it('rejects a satisfies id nobody ever recorded', () => {
    const reason = designGateReason(
      payload({
        components: [{ ...component(), satisfies: ['R1', 'D1', 'R9'] }],
        notAddressed: [{ id: 'R2', reason: 'unchanged' }],
      }),
      ctx(),
    );
    expect(reason).toMatch(/R9 is not/);
  });
});

function component(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'P1',
    name: 'Entry point',
    kind: 'api',
    change: 'modified',
    responsibility: ['Dispatch the named operation.'],
    satisfies: ['R1', 'D1'],
    citations: [CITATION],
    ...over,
  };
}

// ── rule 3 — mustCover echo ────────────────────────────────────────────────

describe('rule 3 — mustCover echo', () => {
  it('accepts an echo that matches through punctuation and casing drift', () => {
    const reason = designGateReason(
      payload({ mustCoverEcho: [{ item: 'how SUBTRACTION is exposed!', where: 'design.md' }] }),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('accepts an echo by the triage id alone, whatever the item says', () => {
    const reason = designGateReason(
      payload({ mustCoverEcho: [{ id: 'C1', item: 'my own paraphrase', where: 'design.md' }] }),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('accepts the `C1 — point` line as the triage document prints it', () => {
    const reason = designGateReason(
      payload({ mustCoverEcho: [{ item: `C1: ${MUST_COVER}`, where: 'design.md' }] }),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('rejects an obligation the design never echoes, naming the id to copy', () => {
    const reason = designGateReason(payload({ mustCoverEcho: [] }), ctx());
    expect(reason).toMatch(/The triage demanded these decision points/);
    expect(reason).toMatch(/C1 — How subtraction is exposed/);
    expect(reason).toMatch(/copy its id/);
  });

  it('rejects an echo whose id names no triage point and whose text matches none', () => {
    const reason = designGateReason(
      payload({ mustCoverEcho: [{ id: 'C9', item: 'something else', where: 'design.md' }] }),
      ctx(),
    );
    expect(reason).toMatch(/The triage demanded these decision points/);
  });

  it('rejects an echo that names no place the point is covered', () => {
    const reason = designGateReason(
      payload({ mustCoverEcho: [{ item: MUST_COVER, where: '  ' }] }),
      ctx(),
    );
    expect(reason).toMatch(/leaves `where` empty/);
  });
});

// ── rule 4 — demanded analyses ─────────────────────────────────────────────

describe('rule 4 — demanded analyses', () => {
  it('accepts a discharged failure matrix', () => {
    expect(designGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a demanded analysis that was never done', () => {
    const reason = designGateReason(payload({ analyses: {} }), ctx());
    expect(reason).toMatch(/analyses\.failureMatrix` is empty/);
  });

  it('resolves the demand through the shared kind → payload-key map', () => {
    const reason = designGateReason(
      payload({ analyses: {} }),
      ctx({ triage: triage({ requiredAnalyses: ['threat_model'] }) }),
    );
    expect(reason).toMatch(/analyses\.strideRows` is empty/);
  });

  it('rejects a dependency answered for only some failure modes', () => {
    const reason = designGateReason(
      payload({ analyses: { failureMatrix: [failureCell()] } }),
      ctx(),
    );
    expect(reason).toMatch(/missing: error, partial_failure/);
  });

  it('rejects a red cell accepting a risk nobody registered', () => {
    const reason = designGateReason(
      payload({
        analyses: {
          failureMatrix: [
            failureCell(),
            failureCell({ mode: 'error', resolution: { kind: 'accepted_risk', riskId: 'RISK-9' } }),
            failureCell({ mode: 'partial_failure' }),
          ],
        },
      }),
      ctx(),
    );
    expect(reason).toMatch(/accepted_risk RISK-9/);
  });

  it('rejects a red cell deriving a requirement nobody registered', () => {
    const reason = designGateReason(
      payload({
        analyses: {
          failureMatrix: [
            failureCell(),
            failureCell({ mode: 'error' }),
            failureCell({
              mode: 'partial_failure',
              resolution: { kind: 'derived_requirement', requirementId: 'D9' },
            }),
          ],
        },
      }),
      ctx(),
    );
    expect(reason).toMatch(/derived_requirement D9/);
  });
});

// Three mitigated modes for one dependency — a matrix that discharges the
// demand without pointing at a risk or a derived requirement, so a test can
// perturb those without rule 4 answering first.
function fullMatrix(): Record<string, unknown>[] {
  return [failureCell(), failureCell({ mode: 'error' }), failureCell({ mode: 'partial_failure' })];
}

function failureCell(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dependency: 'formatter',
    mode: 'timeout',
    behavior: 'Pure in-process function.',
    resolution: { kind: 'mitigation', text: 'No remote call.' },
    ...over,
  };
}

// ── rule 5 — alternatives ──────────────────────────────────────────────────

describe('rule 5 — alternatives', () => {
  it('accepts one do-nothing plus two comparably elaborated options', () => {
    expect(designGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a full design that weighs no do-nothing option', () => {
    const alternatives = (BASE_FULL['alternatives'] as Record<string, unknown>[]).map(
      (alternative) => ({ ...alternative, isDoNothing: false }),
    );
    const reason = designGateReason(payload({ alternatives }), ctx());
    expect(reason).toMatch(/exactly one do-nothing alternative; this one has 0/);
  });

  it('rejects a straw man carrying less than half the longest elaboration', () => {
    const alternatives = [...(BASE_FULL['alternatives'] as Record<string, unknown>[])];
    alternatives[2] = { ...alternatives[2], approach: ['No.'], whyRejected: ['No.'] };
    const reason = designGateReason(payload({ alternatives }), ctx());
    expect(reason).toMatch(/alt-2 carr/);
  });

  it('does not demand alternatives at minimal depth', () => {
    const reason = designGateReason(minimalPayload({ alternatives: [] }), minimalCtx());
    expect(reason).toBeNull();
  });
});

// ── rule 6 — citation existence ────────────────────────────────────────────

describe('rule 6 — citation existence', () => {
  it('accepts citations the worktree snapshot knows', () => {
    expect(designGateReason(payload(), ctx({ listing: listingOf(['src/index.js']) }))).toBeNull();
  });

  it('rejects a citation to a file that is not there', () => {
    const reason = designGateReason(payload(), ctx({ listing: listingOf(['README.md']) }));
    expect(reason).toMatch(/Cited path\(s\) do not exist in the worktree: src\/index\.js/);
  });

  it('reads `./src/index.js` and `src\\index.js` as the file `src/index.js`', () => {
    for (const cited of ['./src/index.js', String.raw`src\index.js`, 'src//index.js']) {
      const p = payload({
        components: [
          {
            ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
            citations: [{ path: cited, justification: 'The dispatcher.' }],
          },
        ],
      });
      expect(designGateReason(p, ctx({ listing: listingOf(['src/index.js']) })), cited).toBeNull();
    }
  });

  it('refuses a path outside the repository, whatever the listing', () => {
    const p = payload({
      components: [
        {
          ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
          citations: [{ path: '../etc/passwd', justification: 'Outside.' }],
        },
      ],
    });
    expect(designGateFindings(p, ctx()).map((finding) => finding.code)).toEqual([
      'citation_path_missing',
    ]);
  });

  // D16 (_plans/one-citation-reader-and-shared-helpers.md): a cited line is range-checked against
  // the bytes `prepareGate` read, through the citation reader.
  it('D16: refuses a cited line past the end of its file, and names how many lines it has', () => {
    const contents = new Map([['src/index.js', 'one\ntwo\nthree\n']]);
    const listing = listingOf(['src/index.js']);
    expect(designGateReason(payload(), ctx({ listing, citedContents: contents }))).toBeNull();
    const pastEnd = payload({
      components: [
        {
          ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
          citations: [{ ...CITATION, line: 4 }],
        },
      ],
    });
    const findings = designGateFindings(pastEnd, ctx({ listing, citedContents: contents }));
    expect(findings.map((finding) => finding.code)).toEqual(['citation_line_past_end']);
    expect(findings[0]?.reason).toContain('src/index.js:4 (the file has 3 lines)');
  });

  it('D16: leaves a cited line not checked when its file was not read', () => {
    const pastEnd = payload({
      components: [
        {
          ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
          citations: [{ ...CITATION, line: 999 }],
        },
      ],
    });
    expect(designGateReason(pastEnd, ctx({ listing: listingOf(['src/index.js']) }))).toBeNull();
    const unread = new Map([['src/index.js', null]]);
    expect(
      designGateReason(
        pastEnd,
        ctx({ listing: listingOf(['src/index.js']), citedContents: unread }),
      ),
    ).toBeNull();
  });

  it('D16: prepareGate reads a line-cited file, and the gate refuses its line past the end', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rogo-cited-lines-'));
    /* eslint-disable security/detect-non-literal-fs-filename -- a temp folder this test creates */
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src/index.js'), 'one\ntwo\nthree\n');
    /* eslint-enable security/detect-non-literal-fs-filename */
    try {
      const listing = listingOf(['src/index.js']);
      const pastEnd = payload({
        components: [
          {
            ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
            citations: [
              { ...CITATION, line: 40 },
              { path: 'src/index.js', justification: 'File.' },
            ],
          },
        ],
      });
      expect(citedPaths(pastEnd, listing, 50)).toEqual(['src/index.js']);
      const prepared = await solutionDesignContract.prepareGate?.(
        pastEnd,
        ctx({ worktreeRoot: root, listing }),
      );
      if (prepared === undefined) throw new Error('the design contract reads no cited files');
      expect(designGateFindings(pastEnd, prepared).map((finding) => finding.code)).toEqual([
        'citation_line_past_end',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('collects every citation site once', () => {
    const citations = collectCitations(
      payload({
        interfaceChanges: [{ name: 'entry', change: 'accepts a name', citations: [CITATION] }],
        analyses: {
          failureMatrix:
            BASE_FULL['analyses'] &&
            (BASE_FULL['analyses'] as { failureMatrix: unknown[] }).failureMatrix,
          capacityMath: [
            {
              quantity: 'ops per call',
              formula: 'ops = calls',
              inputs: [{ name: 'calls', value: '1', source: { ...CITATION, line: 9 } }],
              result: '1',
            },
          ],
        },
      }),
    );
    expect(citations.map((citation) => citation.line)).toEqual([3, 9]);
  });
});

// ── rule 6b — cited symbols (design-review-convergence 5.3) ────────────────
// The cited files are read by the contract's `prepareGate` just before the
// gate; these run it against this repository's own files, as a design of
// Rogo would cite them, and against fixture files for what the repo cannot
// show on demand.

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const ACP = 'apps/api/src/agent-execution/infrastructure/agents/harnesses/acp';
const RUN_ERROR = 'harness.run.error';

// The component cites `citation` alone: the base payload's `src/index.js:3` is no file of the
// roots these read, and its line would be read and refused (rule 6).
function withCitation(citation: Record<string, unknown>): SubmitDesignInput {
  const [component] = BASE_FULL['components'] as Record<string, unknown>[];
  return payload({ components: [{ ...component, citations: [citation] }] });
}

async function preparedFor(
  p: SubmitDesignInput,
  root: string = REPO_ROOT,
): Promise<DesignGateContext> {
  if (solutionDesignContract.prepareGate === undefined) {
    throw new Error('the design contract reads no cited files');
  }
  return solutionDesignContract.prepareGate(p, ctx({ worktreeRoot: root }));
}

async function judgedAt(p: SubmitDesignInput, root?: string) {
  const prepared = await preparedFor(p, root);
  return {
    reason: designGateReason(p, prepared),
    codes: designGateFindings(p, prepared).map((finding) => finding.code),
    prepared,
  };
}

function symbolOk(symbol: string): boolean {
  return storedSubmitDesignSchema.safeParse({
    ...BASE_FULL,
    components: [
      {
        ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
        citations: [{ ...CITATION, symbol }],
      },
    ],
  }).success;
}

describe('rule 6b — cited symbols', () => {
  let fixtureRoot: string;
  /* eslint-disable security/detect-non-literal-fs-filename -- a temp folder this spec creates */
  beforeAll(async () => {
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'rogo-cited-symbols-'));
    await writeFile(
      path.join(fixtureRoot, 'comments-only.ts'),
      // A TypeScript file is read as one (`findSymbol`): only its own comments are comments.
      [
        `// Logs ${RUN_ERROR} on failure.`,
        `/* ${RUN_ERROR} */`,
        '/**',
        `   * ${RUN_ERROR}`,
        '   */',
        `export const counter = '${RUN_ERROR}Count';`,
      ].join('\n'),
    );
    await writeFile(
      path.join(fixtureRoot, 'emits.ts'),
      `export function fail(log: Log): void {\n  log.error({}, '${RUN_ERROR}'); // the one line\n}\n`,
    );
    await writeFile(path.join(fixtureRoot, 'huge.ts'), `'${RUN_ERROR}';\n`.repeat(40_000));
    await mkdir(path.join(fixtureRoot, 'a-folder'));
  });
  /* eslint-enable security/detect-non-literal-fs-filename */
  afterAll(async () => {
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  it(`refuses '${RUN_ERROR}' cited at AcpSession.ts, which never emits it`, async () => {
    const { reason, codes } = await judgedAt(
      withCitation({
        path: `${ACP}/AcpSession.ts`,
        justification: 'Logs the run failure.',
        symbol: RUN_ERROR,
      }),
    );
    expect(codes).toEqual(['citation_symbol_missing']);
    expect(reason).toContain(`\`${RUN_ERROR}\` in ${ACP}/AcpSession.ts`);
    expect(reason).toContain('proposed: true');
    expect(reason).toMatch(/Grep for each one/);
  });

  it(`accepts '${RUN_ERROR}' cited at AcpHeadlessRunner.ts, which emits it`, async () => {
    const { reason, prepared } = await judgedAt(
      withCitation({
        path: `${ACP}/AcpHeadlessRunner.ts`,
        justification: 'Logs the run failure.',
        symbol: RUN_ERROR,
      }),
    );
    expect(reason).toBeNull();
    const read = prepared.citedContents?.get(`${ACP}/AcpHeadlessRunner.ts`);
    expect(typeof read === 'object' && read?.kind === 'file' ? read.content : '').toContain(
      RUN_ERROR,
    );
  });

  it('refuses a symbol the cited file names only in comments', async () => {
    const { codes } = await judgedAt(
      withCitation({ path: 'comments-only.ts', justification: 'Logs it.', symbol: RUN_ERROR }),
      fixtureRoot,
    );
    expect(codes).toEqual(['citation_symbol_missing']);
  });

  it('accepts a symbol on a code line, a trailing comment and all', async () => {
    const { reason } = await judgedAt(
      withCitation({ path: 'emits.ts', justification: 'Logs it.', symbol: RUN_ERROR }),
      fixtureRoot,
    );
    expect(reason).toBeNull();
  });

  it('accepts a proposed symbol without looking for it — a listed file is not even read', async () => {
    const p = withCitation({
      path: `${ACP}/AcpSession.ts`,
      justification: 'Will log the run failure here.',
      symbol: RUN_ERROR,
      proposed: true,
    });
    const listing = listingOf([`${ACP}/AcpSession.ts`]);
    expect(citedPaths(p, listing, 50)).toEqual([]);
    const prepared = await solutionDesignContract.prepareGate?.(
      p,
      ctx({ worktreeRoot: REPO_ROOT, listing }),
    );
    expect(prepared === undefined ? 'no hook' : designGateReason(p, prepared)).toBeNull();
    expect(prepared?.citedContents?.has(`${ACP}/AcpSession.ts`)).toBe(false);
  });

  it('leaves a file it could not read not checked — accepted, and logged', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    const p = withCitation({ path: 'huge.ts', justification: 'Oversized.', symbol: 'notThere' });
    const { reason, prepared } = await judgedAt(p, fixtureRoot);
    expect(reason).toBeNull();
    expect([...(prepared.citedContents ?? new Map()).entries()]).toEqual([
      ['huge.ts', { kind: 'unread', why: 'oversized' }],
    ]);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ notChecked: [{ path: 'huge.ts', reason: 'oversized' }] }),
      expect.stringContaining('1 cited file(s) not checked for their lines or symbols'),
    );
    info.mockRestore();
  });

  it('refuses what is not there: a missing file, a path outside the repository, a folder', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    const p = payload({
      components: [
        {
          ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
          citations: [
            { path: 'missing.ts', justification: 'Gone.', symbol: 'notThere' },
            { path: '../etc/passwd', justification: 'Outside.', symbol: 'rootUser' },
          ],
        },
      ],
    });
    const { codes, reason, prepared } = await judgedAt(p, fixtureRoot);
    expect(codes).toEqual(['citation_path_missing']);
    expect(reason).toContain('missing.ts, ../etc/passwd');
    // A path outside the repository is not read at all; a missing file is the doer's, not logged.
    expect([...(prepared.citedContents ?? new Map()).entries()]).toEqual([
      ['missing.ts', { kind: 'unread', why: 'absent' }],
    ]);
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
    // A folder holds no symbol (the citation reader's `lookup`): cite the file.
    const folder = withCitation({
      path: 'a-folder',
      justification: 'A folder.',
      symbol: 'notThere',
    });
    expect((await judgedAt(folder, fixtureRoot)).codes).toEqual(['citation_symbol_missing']);
  });

  it('D15: finds `AcpSession#close`, and refuses a symbol only in a comment, with `findSymbol`', async () => {
    const accepted = await judgedAt(
      withCitation({
        path: `${ACP}/AcpSession.ts`,
        justification: 'Closes the session.',
        symbol: 'AcpSession#close',
      }),
    );
    expect(accepted.reason).toBeNull();
    const refused = await judgedAt(
      withCitation({ path: 'comments-only.ts', justification: 'Logs it.', symbol: RUN_ERROR }),
      fixtureRoot,
    );
    expect(refused.codes).toEqual(['citation_symbol_missing']);
  });

  it('checks nothing when no file was read — a context prepareGate never saw', () => {
    const p = withCitation({
      path: `${ACP}/AcpSession.ts`,
      justification: 'Logs the run failure.',
      symbol: RUN_ERROR,
    });
    expect(designGateReason(p, ctx())).toBeNull();
  });

  it('checks the failure matrix citations too', async () => {
    const analyses = BASE_FULL['analyses'] as { failureMatrix: Record<string, unknown>[] };
    const [first, ...rest] = analyses.failureMatrix;
    const p = payload({
      analyses: {
        failureMatrix: [
          {
            ...first,
            citations: [
              { path: `${ACP}/AcpSession.ts`, justification: 'Logs it.', symbol: RUN_ERROR },
            ],
          },
          ...rest,
        ],
      },
    });
    const listing = listingOf(['src/index.js', `${ACP}/AcpSession.ts`]);
    expect(citedPaths(p, listing, 50)).toEqual(['src/index.js', `${ACP}/AcpSession.ts`]);
    // The base payload's `src/index.js:3` is no file of this repository: rule 6's, alongside.
    expect((await judgedAt(p)).codes).toEqual(['citation_path_missing', 'citation_symbol_missing']);
  });

  it('keeps two citations of one line that name two symbols', () => {
    const p = payload({
      components: [
        {
          ...(BASE_FULL['components'] as Record<string, unknown>[])[0],
          citations: [
            { ...CITATION, symbol: 'dispatch' },
            { ...CITATION, symbol: 'formatResult' },
            { ...CITATION, symbol: 'formatResult' },
          ],
        },
      ],
    });
    expect(collectCitations(p).map((citation) => citation.symbol)).toEqual([
      'dispatch',
      'formatResult',
    ]);
  });

  it('refuses a generic word or a non-identifier as a symbol, at the schema', () => {
    for (const symbol of [RUN_ERROR, 'ErrorKind', 'runHeadless', 'Foo::bar', 'Class#method']) {
      expect(symbolOk(symbol), symbol).toBe(true);
    }
    for (const symbol of ['error', 'config', 'data', 'ab', 'two words', 'a.', '9lives']) {
      expect(symbolOk(symbol), symbol).toBe(false);
    }
  });

  it('refuses through the submit tool, with the rule code on the rejection', async () => {
    const { config, submit } = submitTool();
    const gateContext = ctx({ worktreeRoot: REPO_ROOT });
    solutionDesignContract.bindDraft?.(gateContext, config.state);
    const codes: (readonly string[] | undefined)[] = [];
    const gated = gateSubmit(submit, solutionDesignContract, gateContext, (rejection) => {
      codes.push(rejection.codes);
      return Promise.resolve();
    });
    const [component] = BASE_FULL['components'] as Record<string, unknown>[];
    const cited = (file: string) =>
      asNowSent({
        components: [
          {
            ...component,
            citations: [{ path: `${ACP}/${file}`, justification: 'Logs it.', symbol: RUN_ERROR }],
          },
        ],
      });

    await expect(gated.handler(cited('AcpSession.ts'), toolContext())).rejects.toThrow(
      /Cited symbol\(s\) do not occur/,
    );
    expect(codes).toEqual([['citation_symbol_missing']]);
    await gated.handler(cited('AcpHeadlessRunner.ts'), toolContext());
    expect(codes).toHaveLength(1);
  });
});

// ── rule 7 (retired) — recorded decisions are merged, never demanded ───────

describe('recorded decisions are merged into the payload', () => {
  it('accepts a payload carrying every recorded decision', () => {
    const recorded = storedSubmitDesignSchema.parse(BASE_FULL).decisions;
    expect(
      designGateReason(payload(), ctx({ draft: draftOf({ decisions: recorded }) })),
    ).toBeNull();
  });

  it('accepts a payload that leaves a recorded decision out — the record completes it', () => {
    const recorded = storedSubmitDesignSchema.parse({
      ...BASE_FULL,
      decisions: [DECISION, { ...DECISION, id: 'dd-2', derivedRequirements: [] }],
    }).decisions;
    expect(
      designGateReason(payload(), ctx({ draft: draftOf({ decisions: recorded }) })),
    ).toBeNull();
  });

  it('resolves a derived requirement against a decision that was only recorded', () => {
    // The submit names no decisions at all; D1 points at dd-1, which the run
    // recorded through the tool. That used to be two rejections in a row
    // (decisions dropped, then derived orphan); now it is a complete payload.
    const recorded = storedSubmitDesignSchema.parse(BASE_FULL).decisions;
    expect(
      designGateReason(
        payload({ decisions: [] }),
        ctx({ draft: draftOf({ decisions: recorded }) }),
      ),
    ).toBeNull();
  });

  it('merges the recorded set into the payload, the submitted copy winning on an id', () => {
    const recorded = storedSubmitDesignSchema.parse({
      ...BASE_FULL,
      decisions: [
        { ...DECISION, title: 'Recorded title' },
        { ...DECISION, id: 'dd-2', derivedRequirements: [] },
      ],
    }).decisions;
    const merged = withRecordedDecisions(payload(), recorded);
    expect(merged.decisions.map((decision) => decision.id)).toEqual(['dd-1', 'dd-2']);
    expect(merged.decisions[0]?.title).toBe(DECISION.title);
  });

  it('returns the very same payload when nothing is missing', () => {
    const p = payload();
    expect(withRecordedDecisions(p, [])).toBe(p);
  });

  // The wiring, not the rule. Every test above hands the gate a context that
  // already holds the decisions, so all of them passed while the real run
  // failed: `buildGateContext` snapshots the draft BEFORE the session, and
  // `record_design_decision` fires during it. Without `bindDraft` the gate
  // judged every submit against an empty recorded set and rejected the exact
  // payload its own submit tool asks for — "recorded decisions are merged in
  // for you" — costing a headless architect its whole context window.
  it('declares bindDraft, so the gate is given the live draft', () => {
    expect(typeof solutionDesignContract.bindDraft).toBe('function');
  });

  it('sees a decision recorded after the gate context was built', () => {
    const live = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
    // `ctx()` stands in for the pre-run snapshot: empty, as a fresh run's is.
    const gateContext = ctx();
    solutionDesignContract.bindDraft?.(gateContext, live);
    // Mid-run: after the context was built AND after the bind. Binding the
    // array rather than the state object would miss exactly this.
    for (const decision of storedSubmitDesignSchema.parse(BASE_FULL).decisions) {
      live.recordDecision(decision);
    }
    expect(designGateReason(payload({ decisions: [] }), gateContext)).toBeNull();
  });

  it('sees a contradiction flagged after the gate context was built', () => {
    const live = new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID);
    const gateContext = ctx();
    solutionDesignContract.bindDraft?.(gateContext, live);
    live.recordContradictionFlags([
      { decisionMemoryId: 'dm-9-queue-over-cron', byDecisionId: 'dd-1', note: 'contradicts' },
    ]);
    expect(designGateReason(payload(), gateContext)).toMatch(
      /dd-1 contradicts accepted decision dm-9-queue-over-cron/,
    );
  });
});

// ── rule 8 — derived-requirement registry ──────────────────────────────────

describe('rule 8 — derived-requirement registry', () => {
  it('accepts a registry that mirrors the decisions', () => {
    expect(designGateReason(payload(), ctx())).toBeNull();
  });

  // pipeline-efficiency #1d: the registry is the union of what the decisions
  // declare, computed — this used to be refused "declared on a decision but
  // missing from derivedRequirements with a matching fromDecisionId".
  it('completes a registry that left out what a decision declares, rather than refusing it', () => {
    expect(designGateReason(payload({ derivedRequirements: [] }), ctx())).toBeNull();
    const judged = withRecordedDecisions(payload({ derivedRequirements: [] }), []);
    expect(judged.derivedRequirements).toEqual([
      {
        id: 'D1',
        statement: ['Everything renders through the formatter.'],
        rationale: 'Or it drifts.',
        fromDecisionId: 'dd-1',
      },
    ]);
  });

  it('rejects one D-id declared by two decisions', () => {
    const reason = designGateReason(
      payload({ decisions: [DECISION, { ...DECISION, id: 'dd-2', slug: 'second' }] }),
      ctx(),
    );
    expect(reason).toMatch(/Derived requirement id\(s\) D1 is declared more than once/);
  });

  it("replaces a registry entry for a declared D-id with the decision's own copy", () => {
    const judged = withRecordedDecisions(
      payload({
        derivedRequirements: [
          {
            id: 'D1',
            statement: ['A retyped wording.'],
            rationale: 'Retyped.',
            fromDecisionId: 'dd-elsewhere',
          },
        ],
      }),
      [],
    );
    expect(judged.derivedRequirements).toEqual([
      expect.objectContaining({ id: 'D1', fromDecisionId: 'dd-1', rationale: 'Or it drifts.' }),
    ]);
    expect(designGateReason(judged, ctx())).toBeNull();
  });

  it('keeps a registry entry no decision declares, still holding it to its decision', () => {
    const extra = {
      id: 'D2',
      statement: ['Only the registry says so.'],
      rationale: 'Registered by itself.',
      fromDecisionId: 'dd-1',
    };
    const judged = withRecordedDecisions(payload({ derivedRequirements: [extra] }), []);
    expect(judged.derivedRequirements.map((entry) => entry.id)).toEqual(['D1', 'D2']);
    // D2 joins the coverage universe like any derived requirement.
    expect(designGateReason(payload({ derivedRequirements: [extra] }), ctx())).toMatch(
      /D2 is neither satisfied/,
    );
  });

  it('recomputes the registry for a decision recorded after the submit', () => {
    // The engine re-judges the stored submission at the end of the run; a
    // decision recorded after it must not make that payload fail.
    const late = {
      ...DECISION,
      id: 'dd-2',
      slug: 'late',
      derivedRequirements: [
        { id: 'D2', statement: ['Late obligation.'], rationale: 'Recorded last.' },
      ],
    };
    const recorded = storedSubmitDesignSchema.parse({ ...BASE_FULL, decisions: [late] }).decisions;
    const judged = withRecordedDecisions(payload(), recorded);
    expect(judged.derivedRequirements.map((entry) => [entry.id, entry.fromDecisionId])).toEqual([
      ['D1', 'dd-1'],
      ['D2', 'dd-2'],
    ]);
  });

  it('rejects a registry entry pointing at a decision nobody submitted', () => {
    const reason = designGateReason(
      payload({
        decisions: [],
        derivedRequirements: [
          {
            id: 'D1',
            statement: ['Everything renders through the formatter.'],
            rationale: 'Or it drifts.',
            fromDecisionId: 'dd-ghost',
          },
        ],
      }),
      ctx(),
    );
    expect(reason).toMatch(/D1 → dd-ghost/);
  });
});

// ── rule 9 — supersede enforcement ─────────────────────────────────────────

describe('rule 9 — supersede enforcement', () => {
  it('accepts a supersedes naming an accepted decision', () => {
    const reason = designGateReason(
      payload({ decisions: [{ ...DECISION, supersedes: 'dm-9-queue-over-cron' }] }),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('rejects a supersedes naming a decision nobody made', () => {
    const reason = designGateReason(
      payload({ decisions: [{ ...DECISION, supersedes: 'dm-404' }] }),
      ctx(),
    );
    expect(reason).toMatch(/supersede id\(s\) that do not exist: dm-404/);
  });

  it('accepts a flagged contradiction once the decision supersedes it', () => {
    const reason = designGateReason(
      payload({ decisions: [{ ...DECISION, supersedes: 'dm-9-queue-over-cron' }] }),
      ctx({
        draft: draftOf({
          contradictionFlags: [
            { decisionMemoryId: 'dm-9-queue-over-cron', byDecisionId: 'dd-1', note: 'contradicts' },
          ],
        }),
      }),
    );
    expect(reason).toBeNull();
  });

  it('accepts a flagged contradiction whose decision was withdrawn', () => {
    const reason = designGateReason(
      payload({
        decisions: [],
        derivedRequirements: [],
        components: [plumbingComponent()],
        notAddressed: [],
        analyses: { failureMatrix: fullMatrix() },
      }),
      ctx({
        requirementIds: ['R1'],
        draft: draftOf({
          contradictionFlags: [
            { decisionMemoryId: 'dm-9-queue-over-cron', byDecisionId: 'dd-1', note: 'contradicts' },
          ],
        }),
      }),
    );
    expect(reason).toBeNull();
  });

  it('rejects a flagged contradiction the resubmit ignored', () => {
    const reason = designGateReason(
      payload(),
      ctx({
        draft: draftOf({
          contradictionFlags: [
            { decisionMemoryId: 'dm-9-queue-over-cron', byDecisionId: 'dd-1', note: 'contradicts' },
          ],
        }),
      }),
    );
    expect(reason).toMatch(/dd-1 contradicts accepted decision dm-9-queue-over-cron/);
  });
});

// A component that satisfies R1 only — used where the fixture must drop its
// decision (and therefore D1) without opening a coverage hole.
function plumbingComponent(): Record<string, unknown> {
  return component({ satisfies: ['R1'] });
}

// ── rule 11 — assumptions are zod's job ────────────────────────────────────

describe('rule 11 — assumptions explicit', () => {
  it('accepts an explicit "none" with a reason', () => {
    const reason = designGateReason(
      payload({ assumptions: { none: true, reason: ['Everything was stated.'] } }),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('is the schema, not the gate: silence never parses', () => {
    expect(storedSubmitDesignSchema.safeParse(without(BASE_FULL, 'assumptions')).success).toBe(
      false,
    );
  });
});

// ── rule 12 — verification ─────────────────────────────────────────────────

describe('rule 12 — verification', () => {
  it('accepts an open question standing in for an unclassifiable requirement', () => {
    const reason = designGateReason(
      payload({
        verification: [],
        openQuestions: [
          {
            question: 'How would we show D1 holds?',
            owner: 'design',
            blocking: false,
            requirementId: 'D1',
          },
          {
            question: 'How would we show R1 holds?',
            owner: 'design',
            blocking: false,
            requirementId: 'R1',
          },
        ],
      }),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('rejects a satisfied requirement with neither a verification nor a question', () => {
    const reason = designGateReason(payload({ verification: [] }), ctx());
    expect(reason).toMatch(/R1, D1 are satisfied by a component with no verification entry/);
  });

  it('demands nothing for a requirement that is explicitly not addressed', () => {
    expect(designGateReason(payload(), ctx())).toBeNull();
  });
});

// ── rule 13: the code map (architect-grooms-the-code-map Phase 2) ──────────

// A repository whose map claims `apps/api/` for `engine` (rigor full) and
// `apps/web/` for `web`, with a root policy that names no area.
const MAPPED: DesignGateContext['areaIndex'] = {
  format: 'folders',
  definitions: [],
  hubs: [],
  hierarchyErrors: [],
  areas: [
    {
      dir: '',
      areas: [],
      area: null,
      coversSubfolders: true,
      name: '',
      purpose: '',
      features: [],
      sensitivity: 'normal',
      rigor: null,
      maturity: null,
      contractSurface: false,
      risk: null,
      parent: null,
      crossCutting: false,
      depth: 0,
      sourceFile: '_rogo/policy.yaml',
    },
    {
      dir: 'apps/api',
      areas: ['engine'],
      area: 'engine',
      coversSubfolders: true,
      name: 'Engine',
      purpose: 'Runs the pipeline.',
      features: [],
      sensitivity: 'human-required',
      rigor: 'full',
      maturity: null,
      contractSurface: false,
      risk: null,
      parent: null,
      crossCutting: false,
      depth: 0,
      sourceFile: 'apps/api/_rogo/policy.yaml',
    },
    {
      dir: 'apps/web',
      areas: ['web'],
      area: 'web',
      coversSubfolders: true,
      name: 'Web',
      purpose: 'The web app.',
      features: [],
      sensitivity: 'normal',
      rigor: null,
      maturity: null,
      contractSurface: false,
      risk: null,
      parent: null,
      crossCutting: false,
      depth: 0,
      sourceFile: 'apps/web/_rogo/policy.yaml',
    },
  ],
  warnings: [],
  errors: [],
};

const BILLING_ADD = {
  kind: 'add',
  dir: 'apps/api/src/billing',
  functionalArea: 'billing',
  name: 'Billing',
  purpose: 'Invoices customers.',
  features: ['Send an invoice'],
  parent: 'engine',
  rigor: 'full',
  reason: 'Engine is the pipeline; invoicing is a capability of its own.',
};

// The baseline component, placed in `area` — or left unplaced when none is
// given, which is what a design from before the map looks like.
function placed(area?: string, extra: Record<string, unknown> = {}) {
  const component = { ...(BASE_FULL['components'] as Record<string, unknown>[])[0], ...extra };
  if (area === undefined) delete component['areas'];
  else component['areas'] = [area];
  return component;
}

// A component spanning more than one area at once.
function placedIn(areas: string[], extra: Record<string, unknown> = {}) {
  return { ...(BASE_FULL['components'] as Record<string, unknown>[])[0], areas, ...extra };
}

const mapped = () => ctx({ areaIndex: MAPPED });

describe('rule 13 — the code map', () => {
  it('skips placement entirely when the repository has no map', () => {
    expect(designGateReason(payload({ components: [placed()] }), ctx())).toBeNull();
    expect(designGateReason(payload({ components: [placed('anything')] }), ctx())).toBeNull();
  });

  it('accepts a component placed in a declared area', () => {
    expect(designGateReason(payload({ components: [placed('engine')] }), mapped())).toBeNull();
  });

  it('accepts unmapped — an honest "nobody mapped this" beats an invented area', () => {
    expect(designGateReason(payload({ components: [placed('unmapped')] }), mapped())).toBeNull();
  });

  it('demands an area on every component once the repository has a map', () => {
    expect(designGateReason(payload({ components: [placed()] }), mapped())).toContain(
      'Entry point names no `areas`',
    );
  });

  it('accepts a component placed in more than one declared area', () => {
    expect(
      designGateReason(payload({ components: [placedIn(['engine', 'web'])] }), mapped()),
    ).toBeNull();
  });

  it('rejects unmapped combined with a real area at the schema level', () => {
    expect(() => payload({ components: [placedIn(['engine', 'unmapped'])] })).toThrow(
      /may not be combined with a real area/,
    );
  });

  it('says the map declares no areas when that is why every id is unknown', () => {
    // Policy files present, none carrying a functionalArea: a map with
    // nothing in it. The denial must say so — the architect otherwise reads
    // whatever older area list the tree still holds and cites its ids.
    const emptyMap = ctx({
      areaIndex: {
        ...MAPPED,
        areas: MAPPED.areas.slice(0, 1),
      },
    });
    const reason = designGateReason(payload({ components: [placed('billing')] }), emptyMap);
    expect(reason).toMatch(/code map declares none yet/);
    // It points at the central list as where functional areas are defined —
    // never away from it — and names what is not the map.
    expect(reason).toContain('neither its central list (`_rogo/functional-area-list.yaml`)');
    expect(reason).toMatch(
      /`functional-areas.yaml` from an older format, or a doc, is not the map/,
    );
    expect(reason).not.toMatch(/any other area list/);
    expect(reason).toMatch(/Place each component in \['unmapped'\]/);
  });

  it('rejects an area that is neither declared nor proposed', () => {
    const reason = designGateReason(payload({ components: [placed('billing')] }), mapped());
    expect(reason).toContain('Entry point → billing');
    expect(reason).toContain('engine, web, unmapped');
  });

  it('accepts a component placed in an area this design proposes', () => {
    expect(
      designGateReason(
        payload({ components: [placed('billing')], mapProposal: [BILLING_ADD] }),
        mapped(),
      ),
    ).toBeNull();
  });

  it('rejects a proposed area no component lands in — with or without a map', () => {
    const speculative = payload({ components: [placed('engine')], mapProposal: [BILLING_ADD] });
    expect(designGateReason(speculative, mapped())).toContain('no component lands there');
    // Without a map there is no `engine` to be the parent, so the parentless
    // form asks the same question of an unmapped repository.
    const parentless = without(BILLING_ADD, 'parent');
    const unmappedRepo = payload({ components: [placed()], mapProposal: [parentless] });
    expect(designGateReason(unmappedRepo, ctx())).toContain('no component lands there');
  });

  it('rejects a proposal whose id the map already declares', () => {
    const reason = designGateReason(
      payload({
        components: [placed('engine')],
        mapProposal: [{ ...BILLING_ADD, functionalArea: 'engine', dir: 'apps/api/src/engine' }],
      }),
      mapped(),
    );
    expect(reason).toContain('which the map already declares');
  });

  it('rejects the same id proposed twice', () => {
    const reason = designGateReason(
      payload({
        components: [placed('billing')],
        mapProposal: [BILLING_ADD, { ...BILLING_ADD, dir: 'apps/web/src/billing' }],
      }),
      mapped(),
    );
    expect(reason).toContain('more than once');
  });

  it('rejects a folder the compiler would never walk', () => {
    for (const dir of ['node_modules/x', 'apps/api/_rogo', '../elsewhere', '/abs/path']) {
      const reason = designGateReason(
        payload({ components: [placed('billing')], mapProposal: [{ ...BILLING_ADD, dir }] }),
        mapped(),
      );
      expect(reason, dir).toContain('cannot govern');
    }
  });

  it('rejects adding an area in a folder that already carries a policy file', () => {
    const reason = designGateReason(
      payload({
        components: [placed('billing')],
        mapProposal: [{ ...BILLING_ADD, dir: './apps/api/' }],
      }),
      mapped(),
    );
    expect(reason).toContain('already carry a policy file');
    expect(reason).toContain("kind: 'amend'");
  });

  it('rejects a parent that is neither declared nor proposed, or is the area itself', () => {
    const orphan = designGateReason(
      payload({
        components: [placed('billing')],
        mapProposal: [{ ...BILLING_ADD, parent: 'payments' }],
      }),
      mapped(),
    );
    expect(orphan).toContain('billing → payments');
    const self = designGateReason(
      payload({
        components: [placed('billing')],
        mapProposal: [{ ...BILLING_ADD, parent: 'billing' }],
      }),
      mapped(),
    );
    expect(self).toContain('billing → billing');
  });

  it('accepts a parent that this same proposal adds', () => {
    expect(
      designGateReason(
        payload({
          components: [placed('billing'), placed('payments', { name: 'Payments', key: 'P2' })],
          mapProposal: [
            BILLING_ADD,
            {
              kind: 'add',
              dir: 'apps/api/src/payments',
              functionalArea: 'payments',
              name: 'Payments',
              purpose: 'Takes money.',
              parent: 'billing',
              reason: 'Payments sit under billing.',
            },
          ],
        }),
        mapped(),
      ),
    ).toBeNull();
  });

  it('accepts an amendment to a declared area, with no component required', () => {
    expect(
      designGateReason(
        payload({
          components: [placed('engine')],
          mapProposal: [
            {
              kind: 'amend',
              functionalArea: 'web',
              changes: { purpose: 'The web app and its design surface.', rigor: 'full' },
              reason: 'The purpose predates the review surface.',
            },
          ],
        }),
        mapped(),
      ),
    ).toBeNull();
  });

  it('rejects an amendment to an area the map does not declare', () => {
    const reason = designGateReason(
      payload({
        components: [placed('engine')],
        mapProposal: [
          {
            kind: 'amend',
            functionalArea: 'billing',
            changes: { purpose: 'x' },
            reason: 'y',
          },
        ],
      }),
      mapped(),
    );
    expect(reason).toContain('amends billing, which the map does not declare');
  });

  it('rejects an amendment that lowers a floor', () => {
    const reason = designGateReason(
      payload({
        components: [placed('engine')],
        mapProposal: [
          {
            kind: 'amend',
            functionalArea: 'engine',
            changes: { rigor: 'minimal', sensitivity: 'normal' },
            reason: 'Loosen it.',
          },
        ],
      }),
      mapped(),
    );
    expect(reason).toContain('engine: rigor full → minimal');
    expect(reason).toContain('engine: sensitivity human-required → normal');
  });

  it('the schema refuses an amendment that changes nothing', () => {
    expect(() =>
      payload({
        mapProposal: [{ kind: 'amend', functionalArea: 'engine', changes: {}, reason: 'none' }],
      }),
    ).toThrow(/at least one field/);
  });
});

// ── rule 13 with a central list (functional-area-hierarchy 2.7) ────────────

// A repository on the central list: `engine` (rigor full, human-required on
// `apps/api`) with `running-steps` under it on `apps/api/src/steps` and a
// folderless level-3 `retrying-a-step` under that; `web` on two folders,
// formerly `frontend`; the root names `shared`; and `apps/api/src/billing`
// carries labels only, naming no id.
const CENTRAL_FILES: Record<string, string> = {
  '_rogo/functional-area-list.yaml': `functionalAreas:
  - id: shared
    name: Shared code
    purpose: What every functional area uses.
    crossCutting: true
  - id: engine
    name: Engine
    purpose: Runs the pipeline.
  - id: running-steps
    name: Running steps
    purpose: Runs one step.
    parent: engine
  - id: retrying-a-step
    name: Retrying a step
    purpose: Runs a failed step again.
    parent: running-steps
  - id: web
    name: Web
    purpose: The web app.
    formerly: [frontend]
`,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
  'apps/api/_rogo/policy.yaml':
    'functionalAreas: [engine]\nrigor: full\nsensitivity: human-required\n',
  'apps/api/src/steps/_rogo/policy.yaml': 'functionalAreas: [running-steps]\n',
  'apps/api/src/billing/_rogo/policy.yaml': 'risk: high\n',
  'apps/web/_rogo/policy.yaml': 'functionalAreas: [web]\n',
  'packages/web-kit/_rogo/policy.yaml': 'functionalAreas: [web]\n',
};

async function centralCtx(): Promise<DesignGateContext> {
  const files = new Map(Object.entries(CENTRAL_FILES));
  const index = await compileAreaIndexFromFiles([...files.keys()], (relPath) =>
    Promise.resolve(files.get(relPath) ?? null),
  );
  expect(index.format).toBe('central');
  expect(index.errors).toEqual([]);
  return ctx({ areaIndex: index });
}

const LEVEL3_ADD = {
  kind: 'add',
  functionalArea: 'backing-off',
  name: 'Backing off',
  purpose: 'Waits longer between retries.',
  parent: 'retrying-a-step',
  reason: 'Backing off is a capability of its own inside retrying.',
};

describe('rule 13 — a repository with a central list', () => {
  it('accepts a component placed at any depth, a folderless or a former id included', async () => {
    const central = await centralCtx();
    for (const area of ['engine', 'running-steps', 'retrying-a-step', 'frontend', 'shared']) {
      expect(designGateReason(payload({ components: [placed(area)] }), central), area).toBeNull();
    }
  });

  it('accepts a folderless addition at level 4, under a folderless parent', async () => {
    expect(
      designGateReason(
        payload({ components: [placed('backing-off')], mapProposal: [LEVEL3_ADD] }),
        await centralCtx(),
      ),
    ).toBeNull();
  });

  it('refuses a folderless addition in the older format, where its folder defines it', () => {
    const reason = designGateReason(
      payload({ components: [placed('billing')], mapProposal: [without(BILLING_ADD, 'dir')] }),
      mapped(),
    );
    expect(reason).toContain('has no central list (`_rogo/functional-area-list.yaml`)');
    expect(reason).toContain('add billing: no dir');
  });

  it('refuses an amendment naming a folder in the older format', () => {
    const reason = designGateReason(
      payload({
        components: [placed('engine')],
        mapProposal: [
          { kind: 'amend', functionalArea: 'web', dir: 'apps/web/src', reason: 'Its code moved.' },
        ],
      }),
      mapped(),
    );
    expect(reason).toContain('amend web: dir apps/web/src');
  });

  it('refuses folder fields with no folder to put them on', async () => {
    const reason = designGateReason(
      payload({
        components: [placed('backing-off')],
        mapProposal: [{ ...LEVEL3_ADD, rigor: 'full', coversSubfolders: false }],
      }),
      await centralCtx(),
    );
    expect(reason).toContain('backing-off: coversSubfolders, rigor');
    expect(reason).toContain("belong to a folder's `_rogo/policy.yaml`");
  });

  it('refuses features: the central list carries none', async () => {
    const reason = designGateReason(
      payload({
        components: [placed('backing-off')],
        mapProposal: [{ ...LEVEL3_ADD, features: ['Back off'] }],
      }),
      await centralCtx(),
    );
    expect(reason).toContain('sets features on backing-off');
  });

  it('calls a folder governed only when its policy names an id', async () => {
    const central = await centralCtx();
    const into = (dir: string) =>
      designGateReason(
        payload({
          components: [placed('billing')],
          mapProposal: [{ ...BILLING_ADD, features: [], dir }],
        }),
        central,
      );
    const governed = into('apps/api/src/steps');
    expect(governed).toContain('whose policy already names one: billing → apps/api/src/steps');
    expect(governed).toContain('propose the new functional area with no folder of its own');
    // A policy with labels only names nothing: the new id is added to it.
    expect(into('apps/api/src/billing')).toBeNull();
    // A folder with no policy at all, under one that names an id.
    expect(into('apps/api/src/invoices')).toBeNull();
  });

  it('accepts an amendment that points a folder at a functional area, changing nothing else', async () => {
    expect(
      designGateReason(
        payload({
          components: [placed('web')],
          mapProposal: [
            { kind: 'amend', functionalArea: 'web', dir: 'apps/docs', reason: 'Docs are web.' },
          ],
        }),
        await centralCtx(),
      ),
    ).toBeNull();
  });

  it('wants a folder for labels on a functional area with several folders or none', async () => {
    const central = await centralCtx();
    const amend = (functionalArea: string, extra: Record<string, unknown> = {}) =>
      designGateReason(
        payload({
          components: [placed('engine')],
          mapProposal: [
            {
              kind: 'amend',
              functionalArea,
              changes: { risk: 'high' },
              reason: 'Risky.',
              ...extra,
            },
          ],
        }),
        central,
      );
    expect(amend('web')).toContain('web: risk');
    expect(amend('retrying-a-step')).toContain('retrying-a-step: risk');
    expect(amend('web', { dir: 'apps/web' })).toBeNull();
    // One folder of its own: the labels go there.
    expect(amend('running-steps')).toBeNull();
  });

  it('compares a lowered floor against the folder the labels land on', async () => {
    const central = await centralCtx();
    const lower = (functionalArea: string, dir?: string) =>
      designGateReason(
        payload({
          components: [placed('engine')],
          mapProposal: [
            {
              kind: 'amend',
              functionalArea,
              ...(dir === undefined ? {} : { dir }),
              changes: { rigor: 'minimal' },
              reason: 'Loosen it.',
            },
          ],
        }),
        central,
      );
    // `apps/api` declares rigor full; `apps/api/src/steps` inherits it.
    expect(lower('engine')).toContain('engine: rigor full → minimal');
    expect(lower('running-steps')).toContain('running-steps: rigor full → minimal');
    // `apps/web` has no floor to lower.
    expect(lower('web', 'apps/web')).toBeNull();
  });

  it('refuses a parent that is a former id, or unknown, on an addition or an amendment', async () => {
    const central = await centralCtx();
    const former = designGateReason(
      payload({
        components: [placed('backing-off')],
        mapProposal: [{ ...LEVEL3_ADD, parent: 'frontend' }],
      }),
      central,
    );
    expect(former).toContain('backing-off → frontend');
    const amended = designGateReason(
      payload({
        components: [placed('web')],
        mapProposal: [
          { kind: 'amend', functionalArea: 'web', changes: { parent: 'nowhere' }, reason: 'x' },
        ],
      }),
      central,
    );
    expect(amended).toContain('web → nowhere');
  });

  it('refuses an amendment by a former id: it names the current one', async () => {
    const reason = designGateReason(
      payload({
        components: [placed('web')],
        mapProposal: [
          { kind: 'amend', functionalArea: 'frontend', changes: { purpose: 'x' }, reason: 'y' },
        ],
      }),
      await centralCtx(),
    );
    expect(reason).toContain('amends frontend, which the map does not declare');
  });

  it('refuses a parent change that would make the hierarchy loop', async () => {
    const reason = designGateReason(
      payload({
        components: [placed('engine')],
        mapProposal: [
          {
            kind: 'amend',
            functionalArea: 'engine',
            changes: { parent: 'retrying-a-step' },
            reason: 'Upside down.',
          },
        ],
      }),
      await centralCtx(),
    );
    expect(reason).toContain('makes the hierarchy loop');
    expect(reason).toContain('engine → retrying-a-step → running-steps → engine');
  });

  it('the schema takes an amendment that only names a folder, and refuses one that does nothing', () => {
    expect(() =>
      payload({
        components: [placed('web')],
        mapProposal: [{ kind: 'amend', functionalArea: 'web', dir: 'apps/docs', reason: 'x' }],
      }),
    ).not.toThrow();
    expect(() =>
      payload({ mapProposal: [{ kind: 'amend', functionalArea: 'web', reason: 'x' }] }),
    ).toThrow(/or name a folder \(dir\)/);
  });
});

// ── rule 14 — the high-level design (high-level-design 6.2) ────────────────
// Optional in the schema, demanded of every submission: keys, kinds, then the
// high-level design and the shared checks against the components' keys.

describe('rule 14 — the high-level design', () => {
  it('refuses a design without highLevel, saying what to add', () => {
    const reason = designGateReason(
      storedSubmitDesignSchema.parse(without(BASE_FULL, 'highLevel')),
      ctx(),
    );
    expect(reason).toBe(
      "The design has no `highLevel`. Add the high-level design: `profile` (the change's `shape` and `scale`), a one-sentence `headline`, and the 0–3 `views` that best show a reviewer what changes, naming components only by their keys — then re-submit.",
    );
  });

  it('refuses components without a key, naming them', () => {
    const reason = designGateReason(payload({ components: [without(component(), 'key')] }), ctx());
    expect(reason).toMatch(/^This submission fails 2 checks/);
    expect(reason).toContain(
      "'Entry point' has no `key`. Give every component its own key — P1, P2, … in the order the components are listed — which the high-level design's views name it by, then re-submit.",
    );
    // The view's P1 no longer resolves: the shared check says so too.
    expect(reason).toContain('highLevel.views[0].components[0].key names "P1"');
  });

  it('refuses two components sharing a key, naming the key and both components', () => {
    const reason = designGateReason(
      payload({
        components: [component(), component({ name: 'Formatter', satisfies: [] })],
      }),
      ctx(),
    );
    expect(reason).toBe(
      'More than one component has the same `key`: P1 (Entry point, Formatter). Give each component its own key — P1, P2, … in the order listed — and name them that way in `highLevel.views`, then re-submit.',
    );
  });

  it('refuses components without a kind, listing the kinds', () => {
    expect(designGateReason(payload({ components: [without(component(), 'kind')] }), ctx())).toBe(
      "'Entry point' has no `kind`. Give every component its runtime role — one of ui, api, service, store, worker, integration, config — then re-submit.",
    );
  });

  it('refuses a key in the schema that is not a P-key', () => {
    expect(() => payload({ components: [component({ key: 'K1' })] })).toThrow();
  });

  it("runs the shared checks under highLevel, against the components' keys", () => {
    const reason = designGateReason(
      payload({
        highLevel: {
          ...HIGH_LEVEL,
          views: [
            {
              kind: 'change_map',
              title: 'The entry point',
              why: 'Subtraction joins the dispatch callers already use.',
              components: [
                { key: 'P1', change: 'changed' },
                { key: 'P7', change: 'new' },
              ],
              links: [],
            },
          ],
        },
      }),
      ctx(),
    );
    expect(reason).toBe(
      'highLevel.views[0].components[1].key names "P7", which is not one of the components\' keys (P1). A view draws only the components already listed: use one of those keys, or list the component in `components` first. Then re-submit.',
    );
  });

  it('accepts a high-level design with no views', () => {
    expect(
      designGateReason(payload({ highLevel: { ...HIGH_LEVEL, views: [] } }), ctx()),
    ).toBeNull();
  });
});

// ── minimal depth ──────────────────────────────────────────────────────────

function minimalCtx(over: Partial<DesignGateContext> = {}): DesignGateContext {
  return ctx({
    triage: { depth: 'minimal', mustCover: [MUST_COVER_POINT], requiredAnalyses: [] },
    ...over,
  });
}

// The renderer also runs over payloads that never satisfied the full-depth
// schema — the degrade path, and records written before a schema tightened.
// `alternatives: []` at `depth: 'full'` is exactly that case, and it is the
// one that proves the document now follows the content rather than the enum.
function fullPayloadWithoutAlternatives(): SubmitDesignInput {
  return { ...storedSubmitDesignSchema.parse(BASE_FULL), alternatives: [] };
}

function minimalPayload(over: Record<string, unknown> = {}): SubmitDesignInput {
  const base = without(BASE_FULL, 'alternatives', 'analyses');
  return storedSubmitDesignSchema.parse({ ...base, depth: 'minimal', ...over });
}

// Drop keys without a discarded binding the linter (rightly) calls unused.
function without(source: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}

// ── renderers ──────────────────────────────────────────────────────────────

// The design's own document set, without the ADR files it also writes into
// the shared decision store — those belong to `_rogo/decisions/`, not to this
// CR's design directory.
function designDocs(docs: { relativePath: string; artifactType: string; content: string }[]) {
  return docs.filter((doc) => doc.relativePath.includes('/design/'));
}

function render(input: Partial<Parameters<typeof renderDesignDocs>[0]> = {}) {
  return renderDesignDocs({
    crNumber: 7,
    crSlug: 'add-subtract',
    crTitle: 'Add subtract',
    revision: null,
    payload: payload(),
    today: '2026-08-24',
    coChange: { partners: [], commitsScanned: 0 },
    degraded: false,
    ...input,
  });
}

function bodyOf(docs: ReturnType<typeof renderDesignDocs>, name: string): string {
  const doc = docs.find((artifact) => artifact.relativePath.endsWith(`/${name}`));
  if (doc === undefined) throw new Error(`no ${name} rendered`);
  return doc.content;
}

describe('renderers', () => {
  it('renders the full document set under the CR design directory', () => {
    expect(designDocs(render()).map((doc) => doc.relativePath)).toEqual([
      '_rogo/change-requests/CR-7-add-subtract/design/design.md',
      '_rogo/change-requests/CR-7-add-subtract/design/alternatives.md',
      '_rogo/change-requests/CR-7-add-subtract/design/decisions.md',
      '_rogo/change-requests/CR-7-add-subtract/design/risks.md',
      '_rogo/change-requests/CR-7-add-subtract/design/traceability.md',
      '_rogo/change-requests/CR-7-add-subtract/design/open-questions.md',
      '_rogo/change-requests/CR-7-add-subtract/design/review-summary.md',
    ]);
    expect(designDocs(render()).every((doc) => doc.artifactType === 'design_doc')).toBe(true);
  });

  it('also writes each decision into the shared cross-CR store, as proposed', () => {
    const adrs = render().filter((doc) => doc.relativePath.startsWith('_rogo/decisions/'));
    expect(adrs.length).toBeGreaterThan(0);
    for (const adr of adrs) {
      expect(adr.artifactType).toBe('design_decision');
      // Proposed, not accepted: a decision becomes precedent only when a
      // human approves the design that carried it.
      expect(adr.content).toContain('status: proposed');
      expect(adr.content).toContain('## Context');
    }
  });

  // Phase 2 of five-signal-design-triage: a document is written because its
  // CONTENT exists, not because `depth` said `full`.
  it('renders the reduced set at minimal depth when the design recorded nothing extra', () => {
    const payload = minimalPayload({ verification: [], derivedRequirements: [], notAddressed: [] });
    const docs = designDocs(render({ payload }));
    expect(docs.map((doc) => doc.relativePath.split('/').pop())).toEqual([
      'design.md',
      'decisions.md',
      'risks.md',
      'review-summary.md',
    ]);
  });

  // CR-35: a minimal design that HAD weighed its options wrote none of them
  // down, and its reviewers' standing must-fix ("no alternatives are written
  // anywhere in the design set") could not be discharged at any depth.
  it('writes alternatives.md at minimal depth when the design recorded candidates', () => {
    const payload = minimalPayload({
      alternatives: BASE_FULL['alternatives'],
      verification: [],
      derivedRequirements: [],
      notAddressed: [],
    });
    const names = designDocs(render({ payload })).map((doc) => doc.relativePath.split('/').pop());
    expect(names).toContain('alternatives.md');
  });

  // Traceability is a requirements × components mapping: it appears when the
  // design registered either side of it, at any depth.
  it('writes traceability.md at minimal depth when the design registered verification', () => {
    const names = designDocs(render({ payload: minimalPayload() })).map((doc) =>
      doc.relativePath.split('/').pop(),
    );
    expect(names).toContain('traceability.md');
  });

  it('omits alternatives.md at full depth when no candidate was recorded', () => {
    const payload = fullPayloadWithoutAlternatives();
    const names = designDocs(render({ payload })).map((doc) => doc.relativePath.split('/').pop());
    expect(names).not.toContain('alternatives.md');
  });

  // The exception to "headings never disappear" (high-level-design 6.3): an
  // old design has no `highLevel`, and renders exactly as it always did.
  it('renders no High-level design section for a design without highLevel', () => {
    const old = storedSubmitDesignSchema.parse(without(BASE_FULL, 'highLevel'));
    const body = bodyOf(render({ payload: old }), 'design.md');
    expect(body).not.toContain('## High-level design');
    expect(body).toMatch(/^# Design — CR-7 Add subtract\n\n## Context\n/);
  });

  it('draws a component under its area, and an unmapped one under Other', () => {
    const body = bodyOf(
      render({
        payload: payload({
          components: [
            component({ areas: ['billing'] }),
            component({ key: 'P2', name: 'Formatter', satisfies: [], areas: ['unmapped'] }),
          ],
          highLevel: {
            ...HIGH_LEVEL,
            views: [
              {
                kind: 'change_map',
                title: 'The entry point',
                why: 'Subtraction joins the dispatch callers already use.',
                components: [
                  { key: 'P1', change: 'changed' },
                  { key: 'P2', change: 'unchanged' },
                ],
                links: [{ from: 'P1', to: 'P2', label: 'formats through', change: 'unchanged' }],
              },
            ],
          },
        }),
      }),
      'design.md',
    );
    expect(body).toContain('subgraph a1["billing"]\n    P1["Entry point (changed)"]');
    expect(body).toContain('subgraph a2["Other"]\n    P2["Formatter"]');
  });

  it('renders design.md at full depth', () => {
    expect(bodyOf(render(), 'design.md')).toMatchInlineSnapshot(`
      "# Design — CR-7 Add subtract

      ## High-level design

      **Profile:** behaviour · small

      Subtraction is dispatched by the entry point beside the existing operation.

      ### The entry point

      Subtraction joins the dispatch callers already use.

      \`\`\`mermaid
      flowchart LR
        subgraph a1["Other"]
          P1["Entry point (changed)"]
        end
      \`\`\`

      ## Context

      - The library exposes one operation; the request adds a second.

      ## Goals

      - Expose subtraction

      ## Non-goals

      None stated.

      ## Approach

      - Register the new operation beside the existing one.

      The entry point already dispatches by name, so the new operation joins it there.

      ## Components

      - **Entry point** (modified)
        - Dispatch the named operation.
        - satisfies: R1, D1
        - area: _not placed_
        - \`src/index.js:3\` — Dispatches the arithmetic operation by name.

      ## Map proposal

      None — no component is placed; this repository declares no functional areas.

      ## Interface changes

      None.

      ## Data model changes

      None.

      ## Assumptions

      - Subtraction prints like addition.
      "
    `);
  });

  it('renders the area of each component and the map proposal the reviewer judges', () => {
    const doc = bodyOf(
      render({
        payload: payload({
          components: [placed('billing')],
          mapProposal: [
            BILLING_ADD,
            {
              kind: 'amend',
              functionalArea: 'web',
              changes: { purpose: 'The web app and its review surface.', features: ['Review'] },
              reason: 'The purpose predates the review surface.',
            },
          ],
        }),
      }),
      'design.md',
    );
    expect(doc).toContain('  - area: `billing`');
    expect(doc).toContain(`## Map proposal

- **Add \`billing\`** — Billing, governing \`apps/api/src/billing/\`
  - purpose: Invoices customers.
  - features: Send an invoice
  - parent: \`engine\`
  - process labels: rigor full (a FLOOR)
  - why: Engine is the pipeline; invoicing is a capability of its own.
- **Amend \`web\`** — purpose → The web app and its review surface., features → Review
  - why: The purpose predates the review surface.`);
  });

  it('folds coverage and open questions into design.md at minimal depth', () => {
    expect(bodyOf(render({ payload: minimalPayload() }), 'design.md')).toMatchInlineSnapshot(`
      "# Design — CR-7 Add subtract

      ## High-level design

      **Profile:** behaviour · small

      Subtraction is dispatched by the entry point beside the existing operation.

      ### The entry point

      Subtraction joins the dispatch callers already use.

      \`\`\`mermaid
      flowchart LR
        subgraph a1["Other"]
          P1["Entry point (changed)"]
        end
      \`\`\`

      ## Context

      - The library exposes one operation; the request adds a second.

      ## Goals

      - Expose subtraction

      ## Non-goals

      None stated.

      ## Approach

      - Register the new operation beside the existing one.

      The entry point already dispatches by name, so the new operation joins it there.

      ## Components

      - **Entry point** (modified)
        - Dispatch the named operation.
        - satisfies: R1, D1
        - area: _not placed_
        - \`src/index.js:3\` — Dispatches the arithmetic operation by name.

      ## Map proposal

      None — no component is placed; this repository declares no functional areas.

      ## Interface changes

      None.

      ## Data model changes

      None.

      ## Assumptions

      - Subtraction prints like addition.

      ## Coverage

      | Requirement | Satisfied by | State |
      | --- | --- | --- |
      | D1 | Entry point | satisfied |
      | R1 | Entry point | satisfied |
      | R2 | — | not addressed |

      ## Open questions

      None — the design settled everything it raised.
      "
    `);
  });

  // The design review caught this on a real CR: a requirement with a
  // verification strategy and no component satisfying it was not an uncovered
  // row — it was no row at all, and the table read as complete.
  it('shows a requirement that only appears in verification rather than dropping it', () => {
    const docs = render({
      payload: payload({
        verification: [
          ...(BASE_FULL['verification'] as Record<string, unknown>[]),
          {
            requirementId: 'R4',
            method: 'test',
            shape: 'example',
            strategy: 'npm test and a diff check.',
          },
        ],
      }),
    });
    const coverage = bodyOf(docs, 'traceability.md');
    expect(coverage).toContain('| R4 | — | verified only — no component satisfies it |');
  });

  it('renders traceability with coverage, verification and the advisory neighbors', () => {
    const docs = render({
      coChange: {
        partners: [{ path: 'src/print.js', count: 4, lastSha: 'abc1234' }],
        commitsScanned: 120,
      },
    });
    expect(bodyOf(docs, 'traceability.md')).toMatchInlineSnapshot(`
      "# Traceability — CR-7 Add subtract

      ## Coverage

      | Requirement | Satisfied by | State |
      | --- | --- | --- |
      | D1 | Entry point | satisfied |
      | R1 | Entry point | satisfied |
      | R2 | — | not addressed |

      ## Not addressed

      - **R2** — The printed wording is unchanged.

      ## Verification

      | Requirement | Method | AC shape | Strategy |
      | --- | --- | --- | --- |
      | R1 | test | example | A test asserts the subtraction result. |
      | D1 | inspection | invariant | No operation builds its own output string. |

      ## Impact neighbors

      | Path | Co-changed in | Last commit |
      | --- | --- | --- |
      | \`src/print.js\` | 4 commit(s) | \`abc1234\` |

      _120 commit(s) scanned._
      "
    `);
  });

  it('groups decisions by reversibility, because that is what changes the review', () => {
    const body = bodyOf(render(), 'decisions.md');
    expect(body).toContain('## One-way doors');
    expect(body).toContain('**dd-1 — Reuse the formatter**');
    expect(body).toContain('## Two-way doors\n\nNone.');
  });

  it('leaves the critic placeholder in review-summary at full depth only', () => {
    expect(bodyOf(render(), 'review-summary.md')).toContain('## Critic findings\n\n_Pending._');
    expect(bodyOf(render({ payload: minimalPayload() }), 'review-summary.md')).not.toContain(
      '## Critic findings',
    );
  });

  it('names empty analyses explicitly rather than omitting the section', () => {
    const body = bodyOf(render({ payload: minimalPayload() }), 'risks.md');
    expect(body).toContain('## Threat model (STRIDE)\n\nNot demanded.');
    expect(body).toContain('## Capacity math\n\nNot demanded.');
  });

  it('reports the revision when the workflow told us one', () => {
    expect(bodyOf(render({ revision: 3 }), 'review-summary.md')).toContain('Revision 3 —');
  });

  it('banners every document on the degrade path and still renders the draft decisions', () => {
    const all = render({
      payload: undefined,
      decisions: storedSubmitDesignSchema.parse(BASE_FULL).decisions,
      degraded: true,
    });
    const docs = designDocs(all);
    expect(docs.map((doc) => doc.relativePath.split('/').pop())).toEqual([
      'design.md',
      'decisions.md',
      'risks.md',
      'review-summary.md',
    ]);
    expect(docs.every((doc) => doc.content.includes('> **Degraded:**'))).toBe(true);
    expect(bodyOf(docs, 'decisions.md')).toContain('**dd-1 — Reuse the formatter**');
    expect(bodyOf(docs, 'review-summary.md')).toMatchInlineSnapshot(`
      "# Review summary — CR-7 Add subtract

      > **Degraded:** the run ended without a complete, validated submit; this document reflects everything recorded up to that point.

      ## Summary

      No design was submitted before the run ended.

      ## Coverage state

      No design was submitted before the run ended.

      ## Must read

      - \`design.md\` — the design itself
      - \`risks.md\` — what could go wrong and who owns it

      ## Audit trail

      - \`decisions.md\` — the ADRs this design proposes

      ## What changed

      First submission on record — the workflow did not report a revision number.
      "
    `);
  });
});

// ── tools ──────────────────────────────────────────────────────────────────

const RECORD_ID = 'rec-design-1';

function seedPersister(): InMemoryStore {
  const store = createInMemoryStore();
  const now = new Date('2026-08-24T00:00:00.000Z');
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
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
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  registerArtifactPersister(new FakeArtifactPersister(store));
  return store;
}

afterEach(() => {
  resetArtifactPersister();
});

function toolContext(emitted: SessionEventBody[] = []): SessionToolContext {
  return {
    callId: 'call-1',
    emitEvent: (event) => {
      emitted.push(event);
    },
    // Headless: there is no owner, and this contract registers no ask tool.
    awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
  };
}

// The draft as it was actually persisted — a test that read the in-memory
// state instead would prove nothing about the crash-proof rule.
function persistedDraft(store: InMemoryStore): Record<string, unknown> {
  const outputData = store.activityRecords.get(RECORD_ID)?.outputData;
  if (outputData === null || outputData === undefined) throw new Error('no draft persisted');
  return outputData;
}

// The advertised `depth` schema, as something we can parse against — the
// tool host types the shape as a bag of zod core types.
function depthSchemaOf(shape: Readonly<Record<string, unknown>>) {
  return shape['depth'] as { safeParse: (value: unknown) => { success: boolean } };
}

// What the host SDK PUBLISHES for one advertised field. The submit tool
// advertises its shape and enforces none of it (`advertised-shape.ts`), so the
// discriminator has to be read off the published document, not off the
// validator.
function publishedField(shape: Readonly<Record<string, unknown>>, field: string) {
  const schema = z.toJSONSchema(z.object(shape as z.ZodRawShape), {
    io: 'input',
    unrepresentable: 'any',
  }) as { properties?: Record<string, unknown> };
  return new Map(Object.entries(schema.properties ?? {})).get(field);
}

function toolNamed(config: ReturnType<typeof buildSolutionDesignTools>, name: string) {
  const tool = config.sessionTools.tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no ${name} tool`);
  return tool;
}

describe('tools', () => {
  it('offers exactly the two tools the contract names', () => {
    seedPersister();
    const config = buildSolutionDesignTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: getArtifactPersister(),
      priorOutputs: {},
    });
    expect(config.sessionTools.serverName).toBe('rogo_solution_design');
    expect(config.sessionTools.tools.map((tool) => tool.name)).toEqual([
      'record_design_decision',
      'submit_design',
    ]);
  });

  it('states the gate rules up front and pins depth to the triage verdict', () => {
    seedPersister();
    const config = buildSolutionDesignTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: getArtifactPersister(),
      priorOutputs: { design_triage: { depth: 'full', payload: {} } },
      knownAreaIds: ['engine', 'web'],
    });
    const submit = toolNamed(config, 'submit_design');
    expect(submit.description).toMatch(/`depth` is 'full' — the triage verdict/);
    expect(submit.description).toMatch(/lists every failing check in one rejection/);
    expect(submit.description).toMatch(/uses only these ids: 'engine', 'web'/);
    expect(submit.description).toMatch(/exactly one repo path/);
    expect(submit.description).toMatch(/recorded decisions are merged in for you/);
    // The ADVERTISED discriminator is still the literal the triage set — the
    // model is shown exactly one legal depth.
    expect(publishedField(submit.inputSchema, 'depth')).toMatchObject({ const: 'full' });
    // But the submit tool no longer ENFORCES it. A wrong depth now reaches the
    // contract's own gate, which names the field and records the rejection;
    // refused at the SDK it produced an unexplained `-32602` that Rogo never
    // saw, never counted and never corrected.
    const depth = depthSchemaOf(submit.inputSchema);
    expect(depth.safeParse('full').success).toBe(true);
    expect(depth.safeParse('minimal').success).toBe(true);
  });

  it('says the map declares no areas when the known set is empty', () => {
    seedPersister();
    const config = buildSolutionDesignTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: getArtifactPersister(),
      priorOutputs: {},
      knownAreaIds: [],
    });
    const submit = toolNamed(config, 'submit_design');
    expect(submit.description).toMatch(/code map declares no functional areas/);
    expect(submit.description).toMatch(/`depth` is the triage verdict\./);
    const depth = depthSchemaOf(submit.inputSchema);
    expect(depth.safeParse('minimal').success).toBe(true);
  });

  it('persists a recorded decision into the draft the moment it is made', async () => {
    const store = seedPersister();
    const emitted: SessionEventBody[] = [];
    const config = buildSolutionDesignTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: getArtifactPersister(),
      priorOutputs: {},
    });
    await toolNamed(config, 'record_design_decision').handler(
      { ...DECISION },
      toolContext(emitted),
    );

    expect(emitted.map((event) => event.kind)).toEqual(['decision.recorded']);
    const draft = persistedDraft(store);
    expect(draft['shape']).toBe('solution_design_draft');
    // A restarted run rebuilds from exactly this, never from memory.
    const rehydrated = new DesignSessionState('solution_design@1');
    rehydrated.hydrate(draft);
    expect(rehydrated.decisions().map((decision) => decision.id)).toEqual(['dd-1']);
  });

  it('rejects a supersedes naming no decision the store knows', async () => {
    seedPersister();
    const config = buildSolutionDesignTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: getArtifactPersister(),
      priorOutputs: {},
      knownDecisionMemoryIds: ['dm-9-queue-over-cron'],
    });
    await expect(
      toolNamed(config, 'record_design_decision').handler(
        { ...DECISION, supersedes: 'dm-404' },
        toolContext(),
      ),
    ).rejects.toThrow(/known ids: dm-9-queue-over-cron/);
  });

  it('persists the recorded decisions alongside the submitted payload', async () => {
    const store = seedPersister();
    const config = buildSolutionDesignTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: getArtifactPersister(),
      priorOutputs: {},
    });
    await toolNamed(config, 'record_design_decision').handler({ ...DECISION }, toolContext());
    await toolNamed(config, 'submit_design').handler(payload(), toolContext());

    const draft = persistedDraft(store);
    expect(draft['decisions']).toHaveLength(1);
    expect(draft['submitted']).toBeDefined();
    expect(config.state.submitted()?.depth).toBe('full');
  });
});

// ── what Rogo fills (pipeline-efficiency #1d) ──────────────────────────────
// The registry, the triage's point text and the assumptions wrapper are filled
// by the contract's `normalise` before the schema parses, and the model is no
// longer shown them. The refusals these replace are CR-2's and CR-3's.

// A submission as the model now writes it: no registry, echo rows keyed by id, the high-level
// design — `altitude: 'high'`, and none of the fields only a stored design carries
// (design-levels-adoption 5.2) — and the stored schema's other fields as before.
function asNowSent(over: Record<string, unknown> = {}): Record<string, unknown> {
  const rest = Object.fromEntries(
    Object.entries(BASE_FULL).filter(
      ([key]) =>
        ![
          'derivedRequirements',
          'interfaceChanges',
          'dataModelChanges',
          'analyses',
          'verification',
        ].includes(key),
    ),
  );
  return {
    ...rest,
    altitude: 'high',
    mustCoverEcho: [{ id: 'C1', where: 'design.md#components' }],
    ...over,
  };
}

describe('normalise — the fields Rogo fills', () => {
  it('derives the registry from the submitted and the recorded decisions', () => {
    const late = storedSubmitDesignSchema.parse({
      ...BASE_FULL,
      decisions: [
        {
          ...DECISION,
          id: 'dd-2',
          slug: 'recorded-only',
          derivedRequirements: [
            { id: 'D2', statement: ['Recorded obligation.'], rationale: 'Recorded.' },
          ],
        },
      ],
    }).decisions;
    const normalised = normaliseDesign(asNowSent(), ctx({ draft: draftOf({ decisions: late }) }));
    expect(normalised['derivedRequirements']).toEqual([
      {
        id: 'D1',
        statement: ['Everything renders through the formatter.'],
        rationale: 'Or it drifts.',
        fromDecisionId: 'dd-1',
      },
      {
        id: 'D2',
        statement: ['Recorded obligation.'],
        rationale: 'Recorded.',
        fromDecisionId: 'dd-2',
      },
    ]);
  });

  // CR-3: "An analysis resolves a red cell as derived_requirement D2, D3, D5,
  // which are not in derivedRequirements (none recorded)". The analyses are the detailed design's
  // now (5.2); the registry is still built from the decisions.
  it('passes the schema and the gate with no registry sent', () => {
    const normalised = normaliseDesign(asNowSent(), ctx());
    const parsed = storedSubmitDesignSchema.parse(normalised);
    expect(parsed.derivedRequirements.map((entry) => entry.id)).toEqual(['D1']);
    expect(designGateReason(parsed, ctx())).toBeNull();
  });

  it("fills each echo row's point from the triage by its id, and canonicalises the id", () => {
    const normalised = normaliseDesign(
      asNowSent({ mustCoverEcho: [{ id: 'c1', where: 'design.md#components' }] }),
      ctx(),
    );
    expect(normalised['mustCoverEcho']).toEqual([
      { id: 'C1', item: MUST_COVER, where: 'design.md#components' },
    ]);
  });

  it("replaces a retyped point with the triage's own text, so its length is never refused", () => {
    const normalised = normaliseDesign(
      asNowSent({
        mustCoverEcho: [{ id: 'C1', item: 'x'.repeat(400), where: 'design.md#components' }],
      }),
      ctx(),
    );
    expect(storedSubmitDesignSchema.parse(normalised).mustCoverEcho[0]?.item).toBe(MUST_COVER);
  });

  it('labels a row whose id names no point with that id, so the gate names the missing point', () => {
    const normalised = normaliseDesign(
      asNowSent({ mustCoverEcho: [{ id: 'C9', where: 'design.md#components' }] }),
      ctx(),
    );
    expect(normalised['mustCoverEcho']).toEqual([
      { id: 'C9', item: 'C9', where: 'design.md#components' },
    ]);
    expect(designGateReason(storedSubmitDesignSchema.parse(normalised), ctx())).toMatch(
      /does not echo them: C1 — How subtraction is exposed/,
    );
  });

  it('leaves a row with no id alone — the gate still matches it by text', () => {
    const row = { item: MUST_COVER, where: 'design.md#components' };
    const normalised = normaliseDesign(asNowSent({ mustCoverEcho: [row] }), ctx());
    expect(normalised['mustCoverEcho']).toEqual([row]);
  });

  // CR-2/CR-3: "assumptions: expected object, received array".
  it('wraps a bare list of assumption items in the branch that holds items', () => {
    const items = [{ assumption: 'Subtraction prints like addition.' }];
    const normalised = normaliseDesign(asNowSent({ assumptions: items }), ctx());
    expect(normalised['assumptions']).toEqual({ none: false, items });
    expect(designGateReason(storedSubmitDesignSchema.parse(normalised), ctx())).toBeNull();
  });

  it('leaves an empty list and a list of strings for the schema to refuse', () => {
    for (const assumptions of [[], ['A paragraph of assumptions.']]) {
      const normalised = normaliseDesign(asNowSent({ assumptions }), ctx());
      expect(normalised['assumptions']).toEqual(assumptions);
      expect(storedSubmitDesignSchema.safeParse(normalised).success).toBe(false);
    }
  });

  it('never mutates what was sent', () => {
    const sent = asNowSent({ assumptions: [{ assumption: 'x' }] });
    const before = structuredClone(sent);
    normaliseDesign(sent, ctx());
    expect(sent).toEqual(before);
  });
});

// The full-depth submit tool over a fresh persisted record.
function submitTool() {
  const store = seedPersister();
  const config = buildSolutionDesignTools({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    activityRecordId: RECORD_ID,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: getArtifactPersister(),
    priorOutputs: { design_triage: { depth: 'full', payload: {} } },
  });
  return { store, config, submit: toolNamed(config, 'submit_design') };
}

// A schema as the output-schema section prints it.
// The schema as the output-schema section prints it: compact for a tool call,
// indented for a file a person writes (pipeline-efficiency #11).
function shown(schema: z.ZodType, mode: 'tool' | 'file' = 'tool'): string {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  return mode === 'tool' ? JSON.stringify(json) : JSON.stringify(json, null, 2);
}

describe('the advertised shape — what the architect is asked for', () => {
  it('does not advertise the registry, and asks only id and where per echo row', () => {
    const { submit } = submitTool();
    expect(Object.keys(submit.inputSchema)).not.toContain('derivedRequirements');
    const echo = publishedField(submit.inputSchema, 'mustCoverEcho') as {
      items: { properties: Record<string, unknown>; required: string[] };
    };
    expect(Object.keys(echo.items.properties)).toEqual(['id', 'where']);
    expect(echo.items.required).toEqual(['id', 'where']);
  });

  it("shows the advertised schema in the prompt's output-schema section, the file schema for a file", () => {
    expect(outputSchemaSection(solutionDesignContract, 'tool')).toContain(
      shown(advertisedDesignSchema),
    );
    // A hand-written result.json is never normalised: it is shown everything,
    // with the high-level design required (`fileSchema`).
    expect(outputSchemaSection(solutionDesignContract, 'file')).toContain(
      shown(fileDesignSchema, 'file'),
    );
    expect(outputSchemaSection(solutionDesignContract, 'file')).not.toContain(
      shown(submitDesignSchema, 'file'),
    );
  });

  // Optional when stored (old designs still parse), required wherever it is
  // asked for: the advertised shape, the registered tool and the file shape.
  it('shows highLevel and each component key and kind as required, and stores them optional', () => {
    interface Published {
      required?: string[];
      properties: { components: { items: { required: string[] } } };
    }
    const optionsOf = (schema: z.ZodType): Published[] =>
      (
        z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as unknown as {
          oneOf: Published[];
        }
      ).oneOf;
    const required = (option: Published) => ({
      highLevel: option.required?.includes('highLevel') ?? false,
      key: option.properties.components.items.required.includes('key'),
      kind: option.properties.components.items.required.includes('kind'),
    });
    for (const option of optionsOf(advertisedDesignSchema)) {
      expect(required(option)).toEqual({ highLevel: true, key: true, kind: true });
    }
    for (const option of optionsOf(fileDesignSchema)) {
      expect(required(option)).toEqual({ highLevel: true, key: true, kind: true });
    }
    for (const option of optionsOf(submitDesignSchema)) {
      expect(required(option)).toEqual({ highLevel: false, key: false, kind: false });
    }
    const { submit } = submitTool();
    const registered = z.toJSONSchema(z.object(submit.inputSchema), {
      io: 'input',
      unrepresentable: 'any',
    }) as unknown as Published;
    expect(required(registered)).toEqual({ highLevel: true, key: true, kind: true });
  });

  it('accepts, through the submit gate, a payload carrying none of what Rogo fills', async () => {
    const { store, config, submit } = submitTool();
    const gateContext = ctx();
    solutionDesignContract.bindDraft?.(gateContext, config.state);
    const refused: string[] = [];
    const gated = gateSubmit(submit, solutionDesignContract, gateContext, (_rejection, reason) => {
      refused.push(reason);
      return Promise.resolve();
    });
    await toolNamed(config, 'record_design_decision').handler({ ...DECISION }, toolContext());

    await gated.handler(
      asNowSent({
        decisions: [],
        assumptions: [{ assumption: 'Subtraction prints like addition.' }],
      }),
      toolContext(),
    );

    expect(refused).toEqual([]);
    const submitted = persistedDraft(store)['submitted'] as SubmitDesignInput;
    expect(submitted.derivedRequirements.map((entry) => entry.fromDecisionId)).toEqual(['dd-1']);
    expect(submitted.mustCoverEcho).toEqual([
      { id: 'C1', item: MUST_COVER, where: 'design.md#components' },
    ]);
    expect(submitted.assumptions).toMatchObject({ none: false });
  });
});

// ── null payloads (conventions L) ──────────────────────────────────────────

describe('null payloads', () => {
  const scenarios: ContractScenario[] = ['full', 'minimal'];

  // The hermetic upstream: an intake that recorded R1/R2 and a triage whose
  // own canned verdict at this depth named these obligations.
  function hermeticCtx(scenario: ContractScenario): DesignGateContext {
    const full = scenario === 'full';
    return ctx({
      triage: {
        depth: full ? 'full' : 'minimal',
        mustCover: full
          ? [
              { id: 'C1', point: 'How the new operation is exposed' },
              { id: 'C2', point: 'How results are formatted for printing' },
            ]
          : [{ id: 'C1', point: 'The exact wording of the summary line' }],
        requiredAnalyses: full ? ['failure_modes'] : [],
      },
      knownDecisionMemoryIds: [],
    });
  }

  it.each(scenarios)('%s parses its own schema and passes its own gate', (scenario) => {
    const canned = nullDesignPayload(scenario, ['R1', 'R2']);
    expect(() => storedSubmitDesignSchema.parse(canned)).not.toThrow();
    expect(designGateReason(canned, hermeticCtx(scenario))).toBeNull();
    expect(canned.depth).toBe(scenario);
  });
});

// ── the high-level design (_plans/mvp-rework/07-design-split.md, 7.5) ──────────
// The architect submits at `altitude: 'high'`: no file is cited, no analysis done and no
// verification written — the detailed design carries them. A design without `altitude` is a whole
// design from before the split, judged as before.

const CLEAR_QUESTION = {
  kind: 'question',
  id: 'q1',
  question: 'Does Clear ask first?',
  why: 'Customers see it.',
  affects: ['design.clear'],
  context: 'The request does not say.',
  options: [
    { id: 'a', label: 'At once', detail: '', recommended: true, reason: 'Fewer steps' },
    { id: 'b', label: 'It asks', detail: '' },
  ],
};

function highLevelPayload(over: Record<string, unknown> = {}): SubmitDesignInput {
  const components = (BASE_FULL['components'] as Record<string, unknown>[]).map((entry) =>
    Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'citations')),
  );
  const withoutAnalyses = Object.fromEntries(
    Object.entries(BASE_FULL).filter(([key]) => key !== 'analyses'),
  );
  return storedSubmitDesignSchema.parse({
    ...withoutAnalyses,
    altitude: 'high',
    components,
    verification: [],
    ...over,
  });
}

describe('the high-level design', () => {
  it('passes with no citations, no analyses and no verification', () => {
    const highLevel = highLevelPayload();
    expect(highLevel.components[0]?.citations).toEqual([]);
    expect(designGateFindings(highLevel, ctx())).toEqual([]);
  });

  it('is asked for `altitude` and shown no citation, analysis or verification field', () => {
    for (const shown of [advertisedDesignSchema, fileDesignSchema]) {
      for (const option of shown.options) {
        expect(option.shape.altitude.safeParse('high').success).toBe(true);
        // Required: a payload without it is refused on it.
        const issues = option.safeParse({}).error?.issues ?? [];
        expect(issues.some((issue) => issue.path[0] === 'altitude')).toBe(true);
        for (const field of ['interfaceChanges', 'dataModelChanges', 'analyses', 'verification']) {
          expect(Object.keys(option.shape), field).not.toContain(field);
        }
        expect(Object.keys(option.shape.components.element.shape)).not.toContain('citations');
        expect(Object.keys(option.shape.approach.shape)).not.toContain('diagrams');
      }
    }
  });

  it('a whole design without `altitude` is still held to a citation per component', () => {
    const whole = payload({
      components: [{ ...(BASE_FULL['components'] as Record<string, unknown>[])[0], citations: [] }],
    });
    expect(designGateFindings(whole, ctx()).map((finding) => finding.code)).toEqual([
      'component_uncited',
    ]);
  });

  it('a whole design without `altitude` still owes its analyses and its verification', () => {
    const whole = payload({ analyses: {}, verification: [] });
    expect(designGateFindings(whole, ctx()).map((finding) => finding.code)).toEqual([
      'analysis_missing',
      'verification_missing',
    ]);
  });

  it('renders where the detail is, instead of None', () => {
    const docs = renderDesignDocs({
      crNumber: 1,
      crSlug: 'x',
      crTitle: 'X',
      revision: 1,
      payload: highLevelPayload(),
      coChange: { partners: [], commitsScanned: 0 },
      degraded: false,
      today: '2026-10-18',
    });
    const design = docs.find((doc) => doc.relativePath.endsWith('/design/design.md'))?.content;
    expect(design).toContain(
      '## Interface changes\n\nIn the detailed design (`detailed-design.md`).',
    );
    expect(design).toContain(
      '## Data model changes\n\nIn the detailed design (`detailed-design.md`).',
    );
    const traceability = docs.find((doc) =>
      doc.relativePath.endsWith('/design/traceability.md'),
    )?.content;
    expect(traceability).toContain(
      '## Verification\n\nIn the detailed design (`detailed-design.md#Verification`).',
    );
  });

  it('can ask the owner after its design is accepted, until it answered the finish check', async () => {
    const worktree = await mkdtemp(path.join(tmpdir(), 'rogo-high-level-'));
    const store = createInMemoryStore();
    store.activityRecords.set('rec-1', {
      id: 'rec-1',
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
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    try {
      const engine = createEngine({
        ...specRunTools(),
        persister: new FakeArtifactPersister(store),
        comments: new TestStepComments(store),
        audit: new FakeAuditEmitter(),
        personAsks: { store: new TestPersonAsks(store), judge: new FakeAskJudge() },
      });
      const triage = {
        depth: 'full',
        payload: {
          mustCover: [MUST_COVER_POINT],
          requiredAnalyses: [{ kind: 'failure_modes' }],
        },
      };
      const design = highLevelPayload();
      const results: unknown[] = [];
      const host: ActivityHost = {
        personAsk: 'end_attempt',
        obtainSubmission: async ({ session }) => {
          const { state } = session;
          if (!(state instanceof DesignSessionState)) throw new Error('not the design state');
          const call = async () => {
            const tool = session.sessionTools.tools.find((entry) => entry.name === 'ask_person');
            try {
              results.push(
                await tool?.handler(
                  { items: [CLEAR_QUESTION] },
                  {
                    callId: 'call-1',
                    emitEvent: vi.fn(),
                    awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
                  },
                ),
              );
            } catch (error) {
              results.push(error instanceof Error ? error.message : error);
            }
          };
          state.recordSubmission(design);
          await call();
          const record = state.validationRecord() ?? emptyValidationRecord('rec-1');
          state.recordValidationRecord(
            withReadyQuestions(record, [{ ref: 'risk:RISK-1' }], '2026-10-18T00:00:00.000Z'),
          );
          state.recordSubmission({ ...design, readyCheck: [] });
          await call();
          state.recordSubmission(design);
          await call();
          return { payload: undefined, degraded: false, reason: 'asked' };
        },
      };
      await engine.runActivity(
        { contract: solutionDesignContract, activityRole: 'designer' },
        host,
        {
          activityRecordId: 'rec-1',
          changeRequestId: 'cr-1',
          phaseId: null,
          planPhaseId: null,
          activityType: 'solution_architect',
          crNumber: 1,
          crSlug: 'x',
          crTitle: 'X',
          worktreePath: worktree,
          crDocsDir: `${worktree}/_rogo/change-requests/CR-1-x`,
          stepKey: 'step/cycle-1',
          priorOutputs: {
            design_triage: triage,
            request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }] } },
          },
          stepParameters: { cycle: 1 },
          documents: null,
          today: '2026-10-18',
          agentId: 'agent-person',
          askPerson: { maxPerStep: 3, askedSoFar: 0, priorItems: [], judgeDeadlineMs: 1000 },
        },
      );
      expect(results[0]).toContain('Your submission was accepted');
      expect(results[1]).toContain('Your submission was accepted');
      expect(results[2]).toMatchObject({ asked: true });
    } finally {
      resetDecisionMemory();
      resetCoChangeIndex();
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('runs through the finalize host as a person’s `result.json`, unnormalised', async () => {
    const worktree = await mkdtemp(path.join(tmpdir(), 'rogo-high-level-'));
    const store = createInMemoryStore();
    store.activityRecords.set('rec-1', {
      id: 'rec-1',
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
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    try {
      const engine = createEngine({
        ...specRunTools(),
        persister: new FakeArtifactPersister(store),
        comments: new TestStepComments(store),
        audit: new FakeAuditEmitter(),
      });
      const triage = {
        depth: 'full',
        payload: {
          mustCover: [MUST_COVER_POINT],
          requiredAnalyses: [{ kind: 'failure_modes' }],
        },
      };
      const run = (payload: unknown) =>
        engine.runActivity(
          { contract: solutionDesignContract, activityRole: 'designer' },
          createFinalizeHost(payload),
          {
            activityRecordId: 'rec-1',
            changeRequestId: 'cr-1',
            phaseId: null,
            planPhaseId: null,
            activityType: 'solution_architect',
            crNumber: 1,
            crSlug: 'x',
            crTitle: 'X',
            worktreePath: worktree,
            crDocsDir: `${worktree}/_rogo/change-requests/CR-1-x`,
            stepKey: 'step/cycle-1',
            priorOutputs: {
              design_triage: triage,
              request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }] } },
            },
            stepParameters: { cycle: 1 },
            documents: null,
            today: '2026-10-18',
            agentId: 'agent-person',
          },
        );
      const highLevel = await run(structuredClone(highLevelPayload()));
      expect(highLevel.delivered ? 'ok' : highLevel.message).toBe('ok');
      // A whole design re-judged the same way is held to its analyses, as before the split.
      const old = await run(structuredClone(payload({ analyses: {} })));
      expect(old.delivered).toBe(false);
    } finally {
      resetDecisionMemory();
      resetCoChangeIndex();
      await rm(worktree, { recursive: true, force: true });
    }
  });
});

// ── rule 15 — the CR functional area list (15-functional-domain-gates, 15.5) ──
// The design completes the change request's list (`functionalAreas`): the code map rules judge
// its new and amended entries as they judged `mapProposal`; every entry is placed or says why
// not; and on a CR the list gates, every declared functional area a component lands in is listed,
// nothing stays `unmapped` on a mapped repository, and nothing of the incoming list is dropped
// in silence.

const ENGINE_PRIMARY = {
  status: 'existing',
  functionalAreaId: 'engine',
  role: 'primary',
  reason: 'the change is about the engine',
} as const;
const BILLING_NEW = {
  status: 'new',
  functionalAreaId: 'billing',
  role: 'touched',
  reason: 'invoicing is a capability of its own',
  name: 'Billing',
  purpose: 'Invoices customers.',
  parent: 'engine',
  dir: 'apps/api/src/billing',
} as const;

function gated(entries: unknown[], over: Partial<DesignGateContext> = {}): DesignGateContext {
  return ctx({
    areaIndex: MAPPED,
    incomingList: {
      gated: true,
      entries: entries as NonNullable<DesignGateContext['incomingList']>['entries'],
    },
    ...over,
  });
}

function listed(entries: unknown[], over: Record<string, unknown> = {}): SubmitDesignInput {
  return payload({ functionalAreas: entries, ...over });
}

describe('rule 15 — the functional area list', () => {
  it('passes a list whose new entry a component lands in, the rest saying why no code lands there', () => {
    const design = listed(
      [{ ...ENGINE_PRIMARY, unusedReason: 'the engine is only the parent here' }, BILLING_NEW],
      { components: [placed('billing')] },
    );
    expect(designGateReason(design, gated([ENGINE_PRIMARY]))).toBeNull();
  });

  it('map_proposal_unused judges every entry: an existing one no component lands in is refused', () => {
    const design = listed([ENGINE_PRIMARY, BILLING_NEW], { components: [placed('billing')] });
    const reason = designGateReason(design, gated([ENGINE_PRIMARY]));
    expect(reason).toContain('mapProposal adds engine but no component lands there');
    expect(reason).toContain('`unusedReason`');
    // With no map, an existing entry is not held to it: nothing can be placed.
    expect(
      designGateFindings(
        listed([{ ...ENGINE_PRIMARY, functionalAreaId: 'unmapped' }], {
          components: [placed()],
        }),
        ctx({ incomingList: { gated: true, entries: [] } }),
      ).map((f) => f.code),
    ).toEqual([]);
  });

  it('component_functional_area_unlisted: a component in a declared functional area not on the list', () => {
    const design = listed([ENGINE_PRIMARY], { components: [placedIn(['engine', 'web'])] });
    const findings = designGateFindings(design, gated([ENGINE_PRIMARY]));
    expect(findings.map((f) => f.code)).toEqual(['component_functional_area_unlisted']);
    expect(findings[0]?.reason).toContain('Entry point → web');
    // A CR from before the list (not gated) is not held to it.
    expect(
      designGateFindings(
        design,
        gated([ENGINE_PRIMARY], {
          incomingList: { gated: false, entries: [] },
        }),
      ).map((f) => f.code),
    ).toEqual([]);
  });

  it('functional_area_unmapped_left: a new component, or an unneeded list entry, on unmapped in a mapped repository', () => {
    const list = [
      { ...ENGINE_PRIMARY, unusedReason: 'parent only' },
      { status: 'existing', functionalAreaId: 'unmapped', role: 'touched', reason: 'r' },
    ];
    const design = listed(list, { components: [placed('unmapped', { change: 'new' })] });
    const findings = designGateFindings(design, gated([ENGINE_PRIMARY]));
    expect(findings.map((f) => f.code)).toEqual(['functional_area_unmapped_left']);
    expect(findings[0]?.reason).toContain('the functional area list, Entry point');
    // Existing code the map leaves unclaimed (a root README) may stay unmapped when only modified,
    // with unmapped on the list — the phase commit covers an unclaimed file by that entry alone.
    expect(
      designGateFindings(
        listed(list, { components: [placed('unmapped', { change: 'modified' })] }),
        gated([ENGINE_PRIMARY]),
      ),
    ).toEqual([]);
    // No map: `unmapped` is the honest answer, and nothing refuses it.
    expect(
      designGateFindings(design, ctx({ incomingList: { gated: true, entries: [] } })).map(
        (f) => f.code,
      ),
    ).toEqual([]);
  });

  it('functional_area_dropped_silently: an incoming entry neither kept nor dropped with a reason', () => {
    const web = { status: 'existing', functionalAreaId: 'web', role: 'touched', reason: 'r' };
    const silent = listed([ENGINE_PRIMARY], { components: [placed('engine')] });
    const findings = designGateFindings(silent, gated([ENGINE_PRIMARY, web]));
    expect(findings.map((f) => f.code)).toEqual(['functional_area_dropped_silently']);
    expect(findings[0]?.reason).toContain('web is on the incoming functional area list');
    const dropped = listed([ENGINE_PRIMARY], {
      components: [placed('engine')],
      droppedFunctionalAreas: [{ functionalAreaId: 'web', reason: 'nothing on the web changes' }],
    });
    expect(designGateFindings(dropped, gated([ENGINE_PRIMARY, web]))).toEqual([]);
    // A gated CR's design with no list at all leaves every incoming entry behind, and lists no
    // functional area its components land in.
    expect(
      designGateFindings(payload({ components: [placed('engine')] }), gated([ENGINE_PRIMARY])).map(
        (f) => f.code,
      ),
    ).toEqual(['component_functional_area_unlisted', 'functional_area_dropped_silently']);
  });

  it('judges a new entry as an addition: one the map declares collides', () => {
    const design = listed([{ ...BILLING_NEW, functionalAreaId: 'web', role: 'primary' }], {
      components: [placed('web')],
    });
    expect(designGateFindings(design, gated([])).map((f) => f.code)).toContain(
      'map_proposal_collides',
    );
  });

  it('a new entry may leave its folder to the detailed design, even on the older format', () => {
    const folderless = { ...BILLING_NEW, dir: undefined };
    const design = listed([{ ...ENGINE_PRIMARY, unusedReason: 'parent only' }, folderless], {
      components: [placed('billing')],
    });
    expect(designGateFindings(design, gated([ENGINE_PRIMARY]))).toEqual([]);
  });

  it('hoists the list’s new ids as the proposed areas, and hands the engine the list', () => {
    const design = listed([{ ...ENGINE_PRIMARY, unusedReason: 'parent only' }, BILLING_NEW], {
      components: [placed('billing')],
    });
    const context = gated([ENGINE_PRIMARY]);
    expect(solutionDesignContract.toOutput(design, context)['proposedAreas']).toEqual(['billing']);
    expect(solutionDesignContract.functionalAreaListOf?.(design, context)).toEqual({
      entries: design.functionalAreas,
      dropped: [],
    });
    expect(solutionDesignContract.functionalAreaListOf?.(payload(), context)).toBeNull();
  });

  it('design.md lists the functional areas instead of a map proposal', () => {
    const design = listed([{ ...ENGINE_PRIMARY, unusedReason: 'parent only' }, BILLING_NEW], {
      components: [placed('billing')],
      droppedFunctionalAreas: [{ functionalAreaId: 'web', reason: 'no web change' }],
    });
    const doc =
      renderDesignDocs({
        crNumber: 3,
        crSlug: 'billing',
        crTitle: 'Billing',
        degraded: false,
        today: '2026-10-19',
        payload: design,
        revision: null,
        decisions: [],
        coChange: { partners: [], commitsScanned: 0 },
        adoptedAssumptions: [],
      }).find((artifact) => artifact.relativePath.endsWith('/design/design.md'))?.content ?? '';
    expect(doc).toContain('## Functional areas');
    expect(doc).not.toContain('## Map proposal');
    expect(doc).toContain('- **`billing`** — new, touched: invoicing is a capability of its own');
    expect(doc).toContain('parent: `engine`; folder `apps/api/src/billing/`');
    expect(doc).toContain('- dropped `web`: no web change');
  });
});

describe('the canned design on a functional area list', () => {
  const LIST = [
    'functionalAreas:',
    '  - id: shared',
    '    name: Shared',
    '    purpose: Tooling.',
    '    crossCutting: true',
    '  - id: sample-app',
    '    name: Sample App',
    '    purpose: The app.',
    '  - id: arithmetic',
    '    name: Arithmetic',
    '    purpose: Adding.',
    '    parent: sample-app',
    'hubs: []',
    '',
  ].join('\n');
  const FILES: Record<string, string> = {
    '_rogo/functional-area-list.yaml': LIST,
    '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
    'src/_rogo/policy.yaml': 'functionalAreas: [arithmetic]\n',
  };
  const INTAKE_ENTRY = {
    status: 'existing',
    functionalAreaId: 'sample-app',
    role: 'primary',
    reason: 'the Null intake names the top-level functional area',
    unusedReason: 'The Null pipeline writes no code.',
  } as const;

  it.each([
    'full',
    'minimal',
  ] as const)('%s on a mapped repository lists null-change under the top-level area and passes its own gate', async (scenario) => {
    const areaIndex = await compileAreaIndexFromFiles(Object.keys(FILES), (p) =>
      Promise.resolve(new Map(Object.entries(FILES)).get(p) ?? null),
    );
    const canned = nullDesignPayload(scenario, ['R1', 'R2'], {
      incoming: [INTAKE_ENTRY],
      areaIndex,
    });
    expect(canned.functionalAreas?.map((e) => [e.functionalAreaId, e.status])).toEqual([
      ['sample-app', 'existing'],
      ['null-change', 'new'],
    ]);
    expect(canned.functionalAreas?.[1]).toMatchObject({
      parent: 'sample-app',
      dir: 'src/null-change',
    });
    expect(canned.components.every((c) => c.areas?.[0] === 'null-change')).toBe(true);
    const context = ctx({
      areaIndex,
      incomingList: { gated: true, entries: [INTAKE_ENTRY] },
      triage:
        scenario === 'full'
          ? {
              depth: 'full',
              mustCover: [
                { id: 'C1', point: 'How the new operation is exposed' },
                { id: 'C2', point: 'How results are formatted for printing' },
              ],
              requiredAnalyses: ['failure_modes'],
            }
          : {
              depth: 'minimal',
              mustCover: [{ id: 'C1', point: 'The exact wording of the summary line' }],
              requiredAnalyses: [],
            },
      knownDecisionMemoryIds: [],
    });
    expect(designGateReason(canned, context)).toBeNull();
  });

  it('picks the next free id when an earlier Null CR already merged null-change into the map', async () => {
    // The e2e stack's `sample-repo` across specs of one seed: a gated Null CR that completed merged
    // `null-change` into develop, and the next canned design must not collide with it.
    const merged: Record<string, string> = {
      ...FILES,
      '_rogo/functional-area-list.yaml': [
        LIST.trimEnd().replace('hubs: []', ''),
        '  - id: null-change',
        '    name: Null change',
        '    purpose: Where the Null pipeline puts its change.',
        '    parent: sample-app',
        'hubs: []',
        '',
      ].join('\n'),
      'src/null-change/_rogo/policy.yaml': 'functionalAreas: [null-change]\n',
    };
    const areaIndex = await compileAreaIndexFromFiles(Object.keys(merged), (p) =>
      Promise.resolve(new Map(Object.entries(merged)).get(p) ?? null),
    );
    const canned = nullDesignPayload('minimal', ['R1'], { incoming: [INTAKE_ENTRY], areaIndex });
    expect(canned.functionalAreas?.map((e) => [e.functionalAreaId, e.status])).toEqual([
      ['sample-app', 'existing'],
      ['null-change-2', 'new'],
    ]);
    expect(canned.functionalAreas?.[1]).toMatchObject({
      parent: 'sample-app',
      dir: 'src/null-change-2',
    });
    expect(canned.components.every((c) => c.areas?.[0] === 'null-change-2')).toBe(true);
    expect(
      designGateReason(
        canned,
        ctx({
          areaIndex,
          incomingList: { gated: true, entries: [INTAKE_ENTRY] },
          requirementIds: ['R1'],
          triage: {
            depth: 'minimal',
            mustCover: [{ id: 'C1', point: 'The exact wording of the summary line' }],
            requiredAnalyses: [],
          },
          knownDecisionMemoryIds: [],
        }),
      ),
    ).toBeNull();
  });

  it('on a mapped repository, drops an unmapped intake entry and lists the top-level area too', async () => {
    const areaIndex = await compileAreaIndexFromFiles(Object.keys(FILES), (p) =>
      Promise.resolve(new Map(Object.entries(FILES)).get(p) ?? null),
    );
    const unmapped = { ...INTAKE_ENTRY, functionalAreaId: 'unmapped', unusedReason: undefined };
    const canned = nullDesignPayload('minimal', ['R1'], { incoming: [unmapped], areaIndex });
    expect(canned.functionalAreas?.map((e) => [e.functionalAreaId, e.status, e.role])).toEqual([
      ['sample-app', 'existing', 'touched'],
      ['null-change', 'new', 'primary'],
    ]);
    expect(canned.droppedFunctionalAreas.map((d) => d.functionalAreaId)).toEqual(['unmapped']);
    expect(
      designGateReason(
        canned,
        ctx({
          areaIndex,
          incomingList: { gated: true, entries: [unmapped] },
          requirementIds: ['R1'],
          triage: {
            depth: 'minimal',
            mustCover: [{ id: 'C1', point: 'The exact wording of the summary line' }],
            requiredAnalyses: [],
          },
          knownDecisionMemoryIds: [],
        }),
      ),
    ).toBeNull();
  });

  it('on a repository with no map keeps the incoming list and its unmapped components', () => {
    const unmapped = { ...INTAKE_ENTRY, functionalAreaId: 'unmapped' };
    const canned = nullDesignPayload('minimal', ['R1'], {
      incoming: [unmapped],
      areaIndex: ctx().areaIndex,
    });
    expect(canned.functionalAreas).toEqual([unmapped]);
    expect(canned.components.every((c) => c.areas?.[0] === 'unmapped')).toBe(true);
  });
});

// model-step-tools 2.3: a narrative heading that repeats a rendered section is qualified by the
// renderer, so `design.md#Interfaces` names one section and the narrative's is still citable.
describe('a narrative heading that repeats a rendered section', () => {
  it('is rendered qualified, and each citation resolves to one section', () => {
    const base = payload();
    const design = bodyOf(
      render({
        payload: {
          ...base,
          approach: {
            ...base.approach,
            narrative: `${base.approach.narrative}\n\n### Components\n\nWhat the narrative says of them.`,
          },
        },
      }),
      'design.md',
    );
    expect(design).toContain('### Approach — Components');
    expect(design).toContain('## Components');
    const sections = sectionsOf('design.md', design);
    expect(matchSection('Components', sections)).toMatchObject({ section: { level: 2 } });
    expect(matchSection('Approach — Components', sections)).toMatchObject({
      section: { level: 3 },
    });
  });
});
