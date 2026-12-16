import { describe, expect, it } from 'vitest';
import { z } from 'zod';

// Widen the typed ActivityOutput union to a Record for key-level asserts.
const rec = (o: unknown): Record<string, unknown> => (o ?? {}) as Record<string, unknown>;

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import {
  buildUserMessage,
  PROMPT_SECTION_BUDGET_BYTES,
  parseByRole,
  userMessageSections,
} from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  areaMapBrief,
  unclaimedFoldersNear,
} from '../../../src/governance/core/code-map-driven-governance/brief.js';
import { readJsonReply } from '../../../src/shared/core/domain/model-reply.js';

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'x',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
    ...over,
  };
}

describe('parseByRole — document (designer)', () => {
  it('writes the final text to design/design.md as an idempotent artifact', () => {
    const out = parseByRole(ctx(), '# Design\n\nThe approach.');
    expect(out.status).toBe('success');
    expect(out.artifacts).toHaveLength(1);
    expect(out.artifacts[0]?.relativePath).toBe(
      '_rogo/change-requests/CR-1-title/design/design.md',
    );
    expect(out.artifacts[0]?.content).toBe('# Design\n\nThe approach.');
    expect(rec(out.outputData)['documentPath']).toBe(
      '_rogo/change-requests/CR-1-title/design/design.md',
    );
  });
});

describe('parseByRole — document (phase planner) writes phase-plan.md', () => {
  it('uses phase-plan.md for the planner role under the document shape', () => {
    const out = parseByRole(
      ctx({ activityRole: 'planner', activityOutputShape: 'document' }),
      'steps',
    );
    expect(out.artifacts[0]?.relativePath).toBe('_rogo/change-requests/CR-1-title/phase-plan.md');
  });
});

describe('parseByRole — review_decision', () => {
  const reviewCtx = ctx({ activityRole: 'reviewer', activityOutputShape: 'review_decision' });

  it('reads decision + comments from the json block', () => {
    const text =
      'Looks off.\n```json\n{"decision":"rejected","comments":"fix the FK","issues":[]}\n```';
    const out = parseByRole(reviewCtx, text);
    expect(out.status).toBe('success');
    expect(rec(out.outputData)['decision']).toBe('rejected');
    expect(rec(out.outputData)['comments']).toBe('fix the FK');
    expect(out.artifacts).toEqual([]);
  });

  it('approves on a clean approved block', () => {
    const text = '```json\n{"decision":"approved","comments":"good"}\n```';
    expect(rec(parseByRole(reviewCtx, text).outputData)['decision']).toBe('approved');
  });

  it('fails safe — no parseable block and ambiguous text → rejected with raw text', () => {
    const out = parseByRole(reviewCtx, 'I am not sure about this design.');
    expect(rec(out.outputData)['decision']).toBe('rejected');
    expect(rec(out.outputData)['comments']).toBe('I am not sure about this design.');
  });

  it('treats a clear "approved" prose with no block as approved', () => {
    const out = parseByRole(reviewCtx, 'This is approved, ship it.');
    expect(rec(out.outputData)['decision']).toBe('approved');
  });
});

describe('parseByRole — code_change (developer)', () => {
  const devCtx = ctx({ activityRole: 'coder', activityOutputShape: 'code_change' });

  it('succeeds with a fileChanges block and emits no artifacts', () => {
    const text =
      '```json\n{"fileChanges":[{"filePath":"src/a.ts","operation":"modify","isTest":false,"summary":"x"}]}\n```';
    const out = parseByRole(devCtx, text);
    expect(out.status).toBe('success');
    expect(out.artifacts).toEqual([]);
    expect(Array.isArray(rec(out.outputData)['fileChanges'])).toBe(true);
  });

  it('fails when no fileChanges summary is present', () => {
    const out = parseByRole(devCtx, 'I changed some files.');
    expect(out.status).toBe('failed');
    expect(out.errorMessage).toBeDefined();
  });
});

// Filler of about `bytes` characters.
function filler(bytes: number, word: string): string {
  return `${word} `.repeat(Math.ceil(bytes / (word.length + 1)));
}

// review-gate-robustness 3a/3c — prod CR-1's intake record was 206 KB, and
// design triage got all of it: 141 KB of it was the session's own seed
// prompt, and `submitted` repeated `payload` byte for byte. This record has
// the same keys at the same sizes (synthetic text, not the customer's).
function cr1ShapedIntakeRecord(): Record<string, unknown> {
  const assessment = {
    request: { restated: [filler(2000, 'restated')], kind: 'change' },
    requirements: Array.from({ length: 12 }, (_, i) => ({
      id: `R${String(i + 1)}`,
      title: `requirement ${String(i + 1)}`,
      statement: [filler(1700, 'statement')],
    })),
    areas: [{ area: 'docs' }],
    openQuestions: [],
  };
  return {
    shape: 'structured',
    contractId: 'request_intake@1',
    documents: ['assessment/requirements.md'],
    prompt: filler(140_000, 'seed-prompt'),
    payload: assessment,
    submitted: assessment,
    decisions: Array.from({ length: 20 }, (_, i) => ({
      id: `D${String(i + 1)}`,
      text: filler(500, 'decided'),
    })),
    askedQuestions: Array.from({ length: 14 }, (_, i) => ({
      id: `Q${String(i + 1)}`,
      text: filler(480, 'asked'),
    })),
    rejections: [],
    ridHighWater: 12,
    factSheet: { repositoryName: 'repo', crNumber: 1 },
    verdict: 'proceed',
    kind: 'change',
    areas: ['docs'],
    requirementIds: ['R1', 'R2'],
    ticketId: 'ticket-1',
    waitingFor: 'request_intake',
    summary: 'Waiting on human verdict for request_intake',
  };
}

describe('buildUserMessage', () => {
  it('inlines prior activity outputs as fenced JSON (they are inputs, not reading)', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          design_triage: { depth: 'full', payload: { mustCover: ['R1', 'R2'] } },
        },
      }),
    );
    expect(msg).toContain('## Prior activity outputs');
    expect(msg).toContain('### design_triage');
    expect(msg).toContain('```json');
    expect(msg).toContain('"mustCover"');
  });

  it('omits the section entirely when no prior outputs were declared', () => {
    expect(buildUserMessage(ctx())).not.toContain('Prior activity outputs');
  });

  // cr-test-pipeline-latency Phase 2 — `renderedDocuments` carried 33 KB of a
  // design reviewer's 80 KB prior-output block: the byte-for-byte content of
  // files the same prompt tells it to read from the worktree.
  it('names the documents a prior output rendered instead of inlining them', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          solution_architect: {
            summary: 'the design',
            renderedDocuments: {
              'design.md': 'a very long design document',
              'traceability.md': 'a very long traceability matrix',
            },
          },
        },
      }),
    );
    expect(msg).toContain('design.md, traceability.md');
    expect(msg).toContain('delivered as files');
    expect(msg).not.toContain('a very long design document');
    // Everything else on the output still goes through verbatim.
    expect(msg).toContain('the design');
  });

  it('leaves a prior output alone when it renders no documents', () => {
    const msg = buildUserMessage(
      ctx({ priorOutputs: { design_triage: { depth: 'full', notes: 'keep me' } } }),
    );
    expect(msg).toContain('"keep me"');
    expect(msg).not.toContain('delivered as files');
  });

  it('a CR-1-sized intake gives a design-triage prompt with every section under budget', () => {
    const record = cr1ShapedIntakeRecord();
    expect(JSON.stringify(record).length).toBeGreaterThan(200_000);
    const sections = userMessageSections(
      ctx({
        activityType: 'design_triage',
        priorOutputs: { request_intake: unwrapPriorOutput(record) },
      }),
    );
    for (const section of sections) {
      expect(Buffer.byteLength(section.text, 'utf8')).toBeLessThan(PROMPT_SECTION_BUDGET_BYTES);
    }
    const prior = sections.find((s) => s.name === 'prior_output')?.text ?? '';
    // What design triage reasons about is all there…
    expect(prior).toContain('"statement"');
    expect(prior).toContain('"decisions"');
    expect(prior).toContain('"verdict":"proceed"');
    // …and what nobody downstream reads is not.
    expect(prior).not.toContain('seed-prompt');
    expect(prior).not.toContain('"submitted"');
    expect(prior).not.toContain('"askedQuestions"');
    expect(prior).not.toContain('"ridHighWater"');
    expect(prior).not.toContain('"factSheet"');
    expect(prior).not.toContain('"rejections"');
  });

  it('keeps `submitted` when it is the only copy of the payload (the `assessment` shape)', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          request_intake: { shape: 'assessment', submitted: { requirements: ['keep me'] } },
        },
      }),
    );
    expect(msg).toContain('"submitted"');
    expect(msg).toContain('keep me');
  });

  it("leaves the record itself whole: the view is the prompt's, not the data's", () => {
    const record = cr1ShapedIntakeRecord();
    const unwrapped = unwrapPriorOutput(record);
    buildUserMessage(ctx({ priorOutputs: { request_intake: unwrapped } }));
    expect(unwrapped['prompt']).toBe(record['prompt']);
    expect(unwrapped['submitted']).toBe(record['submitted']);
    expect(unwrapped['askedQuestions']).toBe(record['askedQuestions']);
  });

  // ── code map: read scope (Phase 6) and the scope verdict (Phase 8.1) ─────

  it('renders read scope as paths, saying outright it is not a boundary', () => {
    const msg = buildUserMessage(
      ctx({
        files: {
          requirements: null,
          design: null,
          plan: null,
          phasePlan: null,
          readScope: ['apps/api/src/a.ts', 'apps/api/src/b.ts'],
        },
      }),
    );
    expect(msg).toContain('## Read scope');
    expect(msg).toContain('`apps/api/src/a.ts`');
    expect(msg).toContain('NOT a boundary');
  });

  it('omits the read-scope section when the activity declared no file_glob', () => {
    expect(buildUserMessage(ctx())).not.toContain('## Read scope');
  });

  // ── code map: the whole map as a brief (architect-grooms-the-code-map) ───

  it('renders the area map with id, folder, purpose and floors', () => {
    const msg = buildUserMessage(
      ctx({
        areaMap: {
          hasMap: true,
          areas: [
            {
              area: 'engine',
              name: 'Engine',
              purpose: 'Runs the pipeline.',
              dir: 'apps/api',
              dirs: ['apps/api'],
              features: ['Run a change request'],
              parent: null,
              crossCutting: false,
              rigor: 'full',
              sensitivity: 'normal',
            },
            {
              area: 'styling',
              name: 'Look and feel',
              purpose: 'How anything is presented.',
              dir: '',
              dirs: [''],
              features: [],
              parent: null,
              crossCutting: true,
              rigor: null,
              sensitivity: 'normal',
            },
          ],
          warnings: ['apps/web/_rogo/policy.yaml: invalid YAML — oops'],
          unclaimedNearChange: ['apps/api/src/billing'],
        },
      }),
    );
    expect(msg).toContain('## Functional areas (the code map)');
    expect(msg).toContain(
      '- `engine` — Engine (apps/api/): Runs the pipeline. (features: Run a change request) [rigor full]',
    );
    // Functional-area-hierarchy 2.2: the line lists the folders (`dirs`); the root is "the
    // repository root", no longer "the whole repository".
    expect(msg).toContain(
      '- `styling` — Look and feel (the repository root): How anything is presented. [cross-cutting]',
    );
    expect(msg).toContain('`_rogo/policy.yaml` files, one per');
    expect(msg).toContain('NO area governs');
    expect(msg).toContain('- `apps/api/src/billing/`');
    expect(msg).toContain('- apps/web/_rogo/policy.yaml: invalid YAML — oops');
  });

  // Functional-area-hierarchy 2.2: a central list's map is described as one; a functional area
  // lists every folder naming it, and one with no folder of its own says so — never "the whole
  // repository".
  it('renders a central list: its wording, several folders, a folderless functional area', () => {
    const entry = {
      features: [],
      crossCutting: false,
      rigor: null,
      sensitivity: 'normal' as const,
    };
    const msg = buildUserMessage(
      ctx({
        areaMap: {
          hasMap: true,
          format: 'central',
          invalid: false,
          areas: [
            {
              ...entry,
              area: 'billing',
              name: 'Billing',
              purpose: 'Charging the customer.',
              dir: 'apps/api/billing',
              dirs: ['apps/api/billing', 'apps/web/billing'],
              parent: null,
            },
            {
              ...entry,
              area: 'refunds',
              name: 'Refunds',
              purpose: 'Giving money back.',
              dir: '',
              dirs: [],
              parent: 'billing',
            },
            {
              ...entry,
              area: 'everywhere',
              name: 'Everywhere',
              purpose: 'Spread out.',
              dir: 'a',
              dirs: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
              parent: null,
            },
          ],
          warnings: [],
          unclaimedNearChange: [],
        },
      }),
    );
    expect(msg).toContain('one central list,');
    expect(msg).toContain('`_rogo/functional-area-list.yaml`');
    expect(msg).not.toContain('one per\nfolder');
    expect(msg).toContain(
      '- `billing` — Billing (apps/api/billing/, apps/web/billing/): Charging the customer.',
    );
    expect(msg).toContain(
      '- `refunds` — Refunds (no folder of its own): Giving money back. [parent `billing`]',
    );
    expect(msg).toContain('(a/, b/, c/, d/, e/, … and 2 more)');
    expect(msg).not.toContain('the whole repository');
  });

  // Functional-area-hierarchy 2.2 (and the 2.5 note on `brief.ts:176-182`): an empty or broken
  // central list is named as such, with its problems — never "any other list is not the map".
  it('says a central list is empty, or invalid with its problems, and nothing about other lists', () => {
    const empty = buildUserMessage(
      ctx({
        areaMap: {
          hasMap: true,
          format: 'central',
          invalid: false,
          areas: [],
          warnings: [],
          unclaimedNearChange: [],
        },
      }),
    );
    expect(empty).toContain('`_rogo/functional-area-list.yaml`, is empty');
    expect(empty).toContain('`["unmapped"]`');
    expect(empty).not.toContain('is not the map');

    const broken = buildUserMessage(
      ctx({
        areaMap: {
          hasMap: true,
          format: 'central',
          invalid: true,
          areas: [],
          warnings: ['_rogo/functional-area-list.yaml: invalid YAML — oops'],
          unclaimedNearChange: [],
        },
      }),
    );
    expect(broken).toContain('the code map is invalid as it stands');
    expect(broken).toContain('- _rogo/functional-area-list.yaml: invalid YAML — oops');
    expect(broken).not.toContain('is not the map');
  });

  // Functional-area-hierarchy 2.2: the brief built from a central list — its format, every
  // folder of an area, floors over everything it covers (a parent takes its child's), a folderless
  // one with its nearest ancestor's, and "unclaimed" by the code map's own rule.
  it('builds the brief from a central list: dirs, covered floors, the new unclaimed', async () => {
    const files: Record<string, string> = {
      '_rogo/functional-area-list.yaml': [
        'functionalAreas:',
        '  - id: shared',
        '    name: Shared',
        '    purpose: Every functional area leans on it.',
        '    crossCutting: true',
        '  - id: billing',
        '    name: Billing',
        '    purpose: Money in.',
        '  - id: payments',
        '    name: Payments',
        '    purpose: Taking payment.',
        '    parent: billing',
        '  - id: refunds',
        '    name: Refunds',
        '    purpose: Giving money back.',
        '    parent: payments',
        '',
      ].join('\n'),
      '_rogo/policy.yaml': 'functionalArea: shared\n',
      'server/billing/_rogo/policy.yaml': 'functionalArea: billing\n',
      'web/billing/_rogo/policy.yaml': 'functionalArea: billing\n',
      'server/payments/_rogo/policy.yaml':
        'functionalArea: payments\nrigor: full\nsensitivity: critical\n',
    };
    const byPath = new Map(Object.entries(files));
    const allPaths = [...byPath.keys(), 'server/billing/a.ts', 'server/tax/b.ts'];
    const index = await compileAreaIndexFromFiles(allPaths, (path) =>
      Promise.resolve(byPath.get(path) ?? null),
    );
    const brief = areaMapBrief(index, unclaimedFoldersNear(index, allPaths, ['server']));
    expect(brief).toMatchObject({ hasMap: true, format: 'central', invalid: false });
    const byId = new Map(brief.areas.map((entry) => [entry.area, entry]));
    expect(byId.get('billing')).toMatchObject({
      dirs: ['server/billing', 'web/billing'],
      rigor: 'full',
      sensitivity: 'critical',
    });
    expect(byId.get('refunds')).toMatchObject({ dirs: [], rigor: 'full' });
    // A folder only the root's policy governs is unclaimed, though the root names `shared`.
    expect(brief.unclaimedNearChange).toEqual(['server/tax']);
  });

  it('says nothing about areas when the repository has no map at all', () => {
    const msg = buildUserMessage(
      ctx({ areaMap: { hasMap: false, areas: [], warnings: [], unclaimedNearChange: [] } }),
    );
    expect(msg).not.toContain('Functional areas');
  });

  // A map with nothing in it is not "no map": the gate runs its area rules
  // there and only `unmapped` passes, so the brief has to say so — or the
  // architect reads an older area list in the tree and cites its ids.
  it('says the map declares no areas when policy files carry no functionalArea', () => {
    const msg = buildUserMessage(
      ctx({
        areaMap: {
          hasMap: true,
          areas: [],
          warnings: ['_rogo/policy.yaml: something odd'],
          unclaimedNearChange: [],
        },
      }),
    );
    expect(msg).toContain('## Functional areas (the code map)');
    expect(msg).toContain('declares NO areas yet');
    expect(msg).toContain('is not the map');
    expect(msg).toContain('(`_rogo/functional-area-list.yaml`, if added, would be the map)');
    expect(msg).toContain('`["unmapped"]`');
    expect(msg).toContain('- _rogo/policy.yaml: something odd');
  });

  it('an empty or invalid central list says so in functional area words', () => {
    const [empty = '', invalid = ''] = [false, true].map((broken) =>
      buildUserMessage(
        ctx({
          areaMap: {
            hasMap: true,
            format: 'central',
            invalid: broken,
            areas: [],
            warnings: [],
            unclaimedNearChange: [],
          },
        }),
      ),
    );
    expect(empty).toContain(
      'is empty: it defines NO functional areas yet. There are no functional area ids to cite.',
    );
    expect(invalid).toContain(
      'defines NO usable functional areas: the code map is invalid as it stands',
    );
    expect(empty).toContain(
      'or list the functional area it needs as a new one in `functionalAreas` (status: `new`)',
    );
    expect(empty).not.toContain('is not the map');
  });

  it('an unreadable map is one line: it could not be read', () => {
    const msg = buildUserMessage(
      ctx({
        areaMap: {
          hasMap: true,
          format: 'unreadable',
          invalid: true,
          areas: [],
          warnings: [],
          unclaimedNearChange: [],
        },
      }),
    );
    const section = msg.slice(msg.indexOf('## Functional areas (the code map)'));
    expect(section.split('\n').slice(0, 3)).toEqual([
      '## Functional areas (the code map)',
      '',
      "The repository's map could not be read: no functional area id is known, so there are none to cite.",
    ]);
    expect(msg).not.toContain('declares NO areas yet');
    expect(msg).not.toContain('functional-area-list.yaml`, if added');
  });

  it('omits the area map when the activity did not ask for it', () => {
    expect(buildUserMessage(ctx())).not.toContain('Functional areas');
  });

  it('renders the scope verdict as evidence, and names the files that left the area', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          phase_committer: {
            committed: true,
            scopeVerdict: {
              kind: 'checked',
              expectedAreas: ['request-intake'],
              inScope: 1,
              outOfScope: 1,
              unexpectedAreas: ['api-schemas'],
              files: [
                {
                  path: 'apps/api/src/change-requests/core/intake/a.ts',
                  status: 'in-scope',
                  area: 'request-intake',
                },
                {
                  path: 'packages/api-schemas/src/x.ts',
                  status: 'out-of-scope',
                  area: 'api-schemas',
                },
              ],
            },
          },
        },
      }),
    );
    expect(msg).toContain('## Scope of this change (evidence, not a finding)');
    expect(msg).toContain('1 file in `request-intake`');
    expect(msg).toContain('1 file in `api-schemas` — which this CR did not name');
    expect(msg).toContain('`packages/api-schemas/src/x.ts`');
    // Framed for judgement, not as a finding already made.
    expect(msg).toContain('frequently correct');
  });

  // Functional-area-hierarchy 2.2: a file in a folder carrying several functional areas is
  // listed with all of them; a verdict recorded before `areas` existed still reads.
  it('names every functional area of a file that left the named ones', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          phase_committer: {
            committed: true,
            scopeVerdict: {
              kind: 'checked',
              expectedAreas: ['billing'],
              inScope: 1,
              outOfScope: 1,
              unexpectedAreas: ['api-schemas', 'shared'],
              files: [
                {
                  path: 'apps/api/billing/a.ts',
                  status: 'in-scope',
                  area: 'billing',
                  areas: ['billing'],
                },
                {
                  path: 'packages/api-schemas/src/x.ts',
                  status: 'out-of-scope',
                  area: 'api-schemas',
                  areas: ['api-schemas', 'shared'],
                },
              ],
            },
          },
        },
      }),
    );
    expect(msg).toContain('1 file in `api-schemas` — which this CR did not name');
    expect(msg).toContain('- `packages/api-schemas/src/x.ts` (api-schemas, shared)');
  });

  it('omits the file list when the change stayed inside its areas', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          phase_committer: {
            scopeVerdict: {
              kind: 'checked',
              expectedAreas: ['request-intake'],
              inScope: 1,
              outOfScope: 0,
              unexpectedAreas: [],
              files: [
                {
                  path: 'apps/api/src/change-requests/core/intake/a.ts',
                  status: 'in-scope',
                  area: 'request-intake',
                },
              ],
            },
          },
        },
      }),
    );
    expect(msg).toContain('## Scope of this change');
    expect(msg).not.toContain('Files outside the areas');
  });

  // A commit that predates the check, or one whose verdict could not be
  // computed. Rendering a heading with nothing under it would read as
  // "nothing was out of scope", which is not something we know.
  it('omits the evidence section for a commit output with no verdict', () => {
    const msg = buildUserMessage(
      ctx({ priorOutputs: { phase_committer: { committed: true, sha: 'abc' } } }),
    );
    expect(msg).not.toContain('## Scope of this change');
  });

  // 15-functional-domain-gates (15.10): the last commit's before-PR functional area findings, which
  // the final review refuses an approval over.
  it('lists the functional area findings the final review refuses an approval over', () => {
    const msg = buildUserMessage(
      ctx({
        priorOutputs: {
          phase_committer: {
            committed: true,
            functionalAreaCheck: {
              phase: [],
              beforePr: [
                {
                  rule: 'functional_area_listed_unused',
                  message: 'No changed code file lands in styling.',
                  items: ['styling'],
                },
              ],
              lintWarnings: [],
            },
          },
        },
      }),
    );
    expect(msg).toContain('## Functional areas (refused if approved)');
    expect(msg).toContain(
      '- `functional_area_listed_unused`: No changed code file lands in styling.',
    );
    const clean = buildUserMessage(
      ctx({
        priorOutputs: {
          phase_committer: {
            committed: true,
            functionalAreaCheck: { phase: [], beforePr: [], lintWarnings: [] },
          },
        },
      }),
    );
    expect(clean).toContain('None: every changed code file lands in');
  });

  it('references docs by path (not inlined), plus phase block + review comments', () => {
    const msg = buildUserMessage(
      ctx({
        files: { requirements: 'REQ', design: 'DES', plan: null, phasePlan: null },
        phase: {
          phaseId: 'p1',
          phaseNumber: 2,
          totalPhases: 3,
          description: 'Build it',
          files: ['src/a.ts'],
          steps: [],
        },
        reviewComments: ['[cycle 1][design_review_l1] tighten the scope'],
        history: '## CR history\n\nTrail at _rogo/change-requests/CR-1-title/steps/',
      }),
    );
    // Relevant CR docs are referenced by path, contents are NOT inlined.
    expect(msg).toContain('_rogo/change-requests/CR-1-title/requirements.md');
    expect(msg).toContain('_rogo/change-requests/CR-1-title/design/design.md');
    expect(msg).not.toContain('REQ');
    expect(msg).not.toContain('DES');
    // The old hardcoded `_rogo/docs/` pointer is gone — repository documents
    // now arrive routed through the `documents` requirement (doc-catalog
    // Phase 3), and this context declared none.
    expect(msg).not.toContain('_rogo/docs/');
    expect(msg).not.toContain('## Repository documents');
    // Prebuilt history section is included verbatim.
    expect(msg).toContain('## CR history');
    expect(msg).toContain('CR-1-title/steps/');
    expect(msg).toContain('## Phase Information');
    expect(msg).toContain('Phase 2 of 3');
    expect(msg).toContain('src/a.ts');
    expect(msg).toContain('## Review Comments');
    expect(msg).toContain('tighten the scope');
  });
});

describe('readJsonReply, keyed_block', () => {
  const phases = { mode: 'keyed_block', key: 'phases' } as const;
  it('returns the keyed value from the first matching block', () => {
    expect(readJsonReply('```json\n{"phases":[1,2]}\n```', z.unknown(), phases)).toEqual({
      ok: true,
      value: [1, 2],
    });
  });
  it('reads no block as no JSON', () => {
    expect(readJsonReply('no blocks here', z.unknown(), phases)).toMatchObject({
      ok: false,
      kind: 'no_json',
    });
  });
  it('takes a bare array only when asked, from the earlier fence', () => {
    const text = '```json\n[{"path":"a.ts"}]\n```\n```json\n{"fileChanges":[{"path":"b.ts"}]}\n```';
    expect(
      readJsonReply(text, z.unknown(), {
        mode: 'keyed_block',
        key: 'fileChanges',
        orBareArray: true,
      }),
    ).toEqual({ ok: true, value: [{ path: 'a.ts' }] });
    expect(readJsonReply(text, z.unknown(), { mode: 'keyed_block', key: 'fileChanges' })).toEqual({
      ok: true,
      value: [{ path: 'b.ts' }],
    });
  });
});
