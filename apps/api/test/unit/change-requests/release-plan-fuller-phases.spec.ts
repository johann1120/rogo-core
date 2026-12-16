// Fewer, fuller phases (pipeline-efficiency #4): the release plan's small-phase
// rule (R17), and work beyond code picked by id from the planning triage's
// numbered list — the planner's `submit_ids` section, `normalise` and the gate
// (R18) — then CR-3's plan through the real submit gate. R7 (a phase names
// files) sits with the other rules in `release-plan.spec.ts`, plus one case
// here.
//
// The CR-3 fixtures are its planning triage and its release plan exactly as
// develop stored them (ledgerly-payments on `rogo-mvp-test`, 2026-09-25).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SubmitReleasePlanInput } from '@rogo/api-schemas';
import { MIN_FILES_PER_PHASE, submitReleasePlanSchema } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  numberBeyondCode,
  renderBeyondCodeBrief,
  triageBeyondCode,
} from '../../../src/change-requests/core/activities/release-plan/beyond-code.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanGateReason } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/index.js';
import { normaliseReleasePlan } from '../../../src/change-requests/core/activities/release-plan/normalise.js';
import { RELEASE_PLAN_CONTRACT_ID } from '../../../src/change-requests/core/activities/release-plan/tools.js';
import {
  contractPromptBrief,
  gateSubmit,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

beforeAll(() => {
  registerActivityContracts();
});

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures');

function fixture(name: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Record<string, unknown>;
}

type Phase = SubmitReleasePlanInput['phases'][number];

// A phase that names `paths`, each new, with one step over all of them. Its split is `one_run`
// (06): every phase of a plan of more than one names a reason, and `one_run` is the one that lets
// no small phase stand.
function phase(id: string, paths: string[], over: Partial<Phase> = {}): Phase {
  return {
    id,
    title: `Deliver ${id}`,
    delivers: ['The slice this phase ships.'],
    files: paths.map((p) => ({ path: p, status: 'new' as const })),
    splitReason: { kind: 'one_run', why: 'The work does not fit one developer run.' },
    after: [],
    beyondCode: [],
    createsFunctionalAreas: [],
    satisfies: ['R1'],
    steps: [
      {
        id: 'S1',
        title: 'Write the slice',
        does: ['Write the slice and its test.'],
        files: paths,
        doneMeans: ['The test passes.'],
        after: [],
      },
    ],
    ...over,
  };
}

function plan(phases: Phase[]): SubmitReleasePlanInput {
  return { summary: ['Ship the slices.'], phases, documentConformance: [] };
}

const ROLLOUT = 'Rollout note: reverting leaves the stored payments behind.';
const README = 'Update the README with the new route.';
// Three paths, a spec among them (06's `phase_without_test`).
const THREE = ['src/a.ts', 'src/a.spec.ts', 'src/c.ts'];

function ctx(over: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  return {
    requirementIds: ['R1'],
    // Untold (a frozen pre-08 table): the triage's list, numbered.
    detailedDesignTold: false,
    designFiles: [],
    beyondCodeList: numberBeyondCode([
      { id: 'P1', beyondCode: [ROLLOUT] },
      { id: 'P2', beyondCode: [README] },
    ]),
    beyondCodeSource: 'planning_triage',
    riskIds: [],
    planningConditions: [],
    listing: null,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    ...over,
  };
}

describe('R7 — a phase names files', () => {
  it('refuses a phase with no files even when it carries work beyond code', () => {
    const reason = releasePlanGateReason(
      plan([
        phase('P1', THREE, { beyondCode: [ROLLOUT] }),
        phase('P2', [], { beyondCode: [README] }),
      ]),
      ctx(),
    );
    // Every finding in one denial (design-review-convergence 7.6): R7's comes first.
    expect(reason).toMatch(/^This submission fails 2 checks[^\n]*\n1\. Phase P2 names no files\./);
    expect(reason).toContain('checks, checklists and conditions are not phases');
    // No deviations to declare a merge in (08): the planner slices.
    expect(reason).not.toContain('deviations');
  });
});

describe('R17 — a small phase merges unless its split is risk_first or stricter_review', () => {
  const noBeyondCode = ctx({ beyondCodeList: [] });
  const SMALL = ['src/d.ts', 'src/d.spec.ts'];

  it('keeps the threshold at 3 — CR-2’s 2-file dashboard phase merges', () => {
    expect(MIN_FILES_PER_PHASE).toBe(3);
  });

  it('refuses a 2-file phase in a plan of more than one phase — one_run keeps no small phase', () => {
    const reason = releasePlanGateReason(
      plan([phase('P1', THREE), phase('P2', SMALL)]),
      noBeyondCode,
    );
    expect(reason).toMatch(
      /^Phase P2 names 2 files \(src\/d\.ts, src\/d\.spec\.ts\) in a plan of 2 phases\./,
    );
    expect(reason).toContain('A phase under 3 files merges into a neighbouring phase');
    expect(reason).toContain(
      'unless it is risk_first or stricter_review — say which in its splitReason',
    );
    expect(reason).not.toContain('deviations');
    expect(reason).not.toContain('standaloneReason');
    expect(reason).toMatch(/re-submit\.$/);
  });

  it('accepts it when its split is stricter_review', () => {
    const reviewed = {
      kind: 'stricter_review' as const,
      why: 'Its files sit under a rigor: full folder.',
    };
    const reason = releasePlanGateReason(
      plan([
        phase('P1', THREE, { splitReason: reviewed }),
        phase('P2', SMALL, { splitReason: reviewed }),
      ]),
      noBeyondCode,
    );
    expect(reason).toBeNull();
  });

  it('accepts it when its split is risk_first', () => {
    const small = phase('P1', SMALL, {
      splitReason: { kind: 'risk_first', why: 'The parser is proven before the rest is built.' },
      riskiestPart: 'The parser of the legacy format.',
    });
    const rest = phase('P2', THREE, {
      splitReason: { kind: 'risk_first', why: 'Builds on the parser P1 proves.' },
      after: [{ phaseId: 'P1', why: 'Reads what the parser returns.' }],
    });
    expect(releasePlanGateReason(plan([small, rest]), noBeyondCode)).toBeNull();
  });

  it('a standaloneReason no longer keeps a small phase', () => {
    const small = phase('P1', SMALL, {
      standaloneReason: 'The column must exist before the code that reads it ships.',
    });
    expect(releasePlanGateReason(plan([small, phase('P2', THREE)]), noBeyondCode)).toMatch(
      /^Phase P1 names 2 files/,
    );
  });

  it('refuses a blank why — it says nothing', () => {
    const small = phase('P1', SMALL, { splitReason: { kind: 'stricter_review', why: '   ' } });
    expect(releasePlanGateReason(plan([small, phase('P2', THREE)]), noBeyondCode)).toMatch(
      /^A plan of 2 phases names why each is a phase of its own, and P1 does not\./,
    );
  });

  it('accepts a small phase in a single-phase plan — there is no neighbour', () => {
    const reason = releasePlanGateReason(plan([phase('P1', SMALL)]), ctx({ beyondCodeList: [] }));
    expect(reason).toBeNull();
  });

  it('accepts phases of 3 files or more', () => {
    const reason = releasePlanGateReason(
      plan([phase('P1', THREE), phase('P2', THREE)]),
      noBeyondCode,
    );
    expect(reason).toBeNull();
  });

  it('counts a path listed twice once', () => {
    const reason = releasePlanGateReason(
      plan([phase('P1', THREE), phase('P2', ['src/d.ts', 'src/d.spec.ts', 'src/d.ts'])]),
      noBeyondCode,
    );
    expect(reason).toMatch(/^Phase P2 names 2 files/);
  });
});

describe('the triage’s work beyond code, numbered once', () => {
  it('numbers entries BC1… in phase order, then entry order, skipping blanks', () => {
    expect(
      numberBeyondCode([
        { id: 'P1', beyondCode: ['a', '  ', 'b'] },
        { id: 'P2', beyondCode: [] },
        'not a phase',
        { id: 'P3', beyondCode: ['c', 7] },
      ]),
    ).toEqual([
      { id: 'BC1', text: 'a', hint: 'triage P1' },
      { id: 'BC2', text: 'b', hint: 'triage P1' },
      { id: 'BC3', text: 'c', hint: 'triage P3' },
    ]);
  });

  it('reads the triage from the prior outputs, stored or drafted', () => {
    const phases = [{ id: 'P1', beyondCode: ['a'] }];
    const one = [{ id: 'BC1', text: 'a', hint: 'triage P1' }];
    expect(triageBeyondCode({ planning_triage: { payload: { phases } } })).toEqual(one);
    expect(triageBeyondCode({ planning_triage: { submitted: { phases } } })).toEqual(one);
    expect(triageBeyondCode({})).toEqual([]);
  });
});

describe('the planner is told the list', () => {
  const prior = {
    planning_triage: {
      payload: {
        phases: [
          { id: 'server-core', beyondCode: ['No migration:\nthe seed stays.', ROLLOUT] },
          { id: 'web-ui', beyondCode: [] },
        ],
      },
    },
  };

  it('lists every entry by id, on one line, with the triage phase that named it', () => {
    const brief = renderBeyondCodeBrief(prior);
    expect(brief).toContain("## Work beyond code — the planning triage's list");
    expect(brief).toContain('- `BC1` — No migration: the seed stays. (triage server-core)');
    expect(brief).toContain(`- \`BC2\` — ${ROLLOUT} (triage server-core)`);
    expect(brief).toContain('by id');
  });

  it('says the triage named none, and that any entry is refused', () => {
    const brief = renderBeyondCodeBrief({
      planning_triage: { payload: { phases: [{ id: 'P1' }] } },
    });
    expect(brief).toContain('The planning triage named no work beyond code');
    expect(brief).toContain('any entry is refused');
    expect(brief).not.toContain('BC1');
  });

  it('reaches the release planner as its submit_ids section', () => {
    expect(
      contractPromptBrief(RELEASE_PLAN_CONTRACT_ID, prior, {
        activityType: 'release_planner',
        stepParameters: {},
      }),
    ).toBe(renderBeyondCodeBrief(prior));
  });

  it('asks for ids in the tool’s output schema, and for the stored text in a file', () => {
    const asked = 'by id from the work-beyond-code list in the message';
    expect(outputSchemaSection(releasePlanContract)).toContain(asked);
    expect(outputSchemaSection(releasePlanContract, 'file')).not.toContain(asked);
  });
});

describe('normalise — an id becomes the triage’s text', () => {
  const listed = ctx().beyondCodeList;

  function storedBeyondCode(beyondCode: unknown[]): unknown {
    const out = normaliseReleasePlan(
      { phases: [{ id: 'P1', beyondCode }] },
      { beyondCodeList: listed },
    );
    return (out['phases'] as { beyondCode: unknown }[])[0]?.beyondCode;
  }

  it.each(['BC2', 'bc2', '`BC2`', ' "BC2" '])('expands %s', (id) => {
    expect(storedBeyondCode([id])).toEqual([README]);
  });

  it('keeps an exact text, and trims one sent with whitespace around it', () => {
    expect(storedBeyondCode([ROLLOUT, `  ${README}\n`])).toEqual([ROLLOUT, README]);
  });

  it('leaves what names no entry exactly as sent, for the gate', () => {
    const sent = ['BC9', 'Surface the carried questions.', 3];
    expect(storedBeyondCode(sent)).toEqual(sent);
  });

  it('leaves a shape it cannot read, and never mutates what was sent', () => {
    const raw = { phases: 'P1', summary: ['x'] };
    expect(normaliseReleasePlan(raw, { beyondCodeList: listed })).toBe(raw);
    const sent = { phases: [{ id: 'P1', beyondCode: ['BC1'] }] };
    const copy = structuredClone(sent);
    normaliseReleasePlan(sent, { beyondCodeList: listed });
    expect(sent).toEqual(copy);
  });
});

describe('R18 — a phase carries only the triage’s entries, as written', () => {
  it('accepts the triage’s exact text', () => {
    const reason = releasePlanGateReason(
      plan([
        phase('P1', THREE, { beyondCode: [ROLLOUT] }),
        phase('P2', THREE, { beyondCode: [README] }),
      ]),
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('refuses an entry the triage never named, and names the list', () => {
    const reason = releasePlanGateReason(
      plan([
        phase('P1', THREE, { beyondCode: [ROLLOUT, 'Final checklist gate over the diff.'] }),
        // Every listed entry placed (08's beyond_code_unplaced), so the one refusal is R18's.
        phase('P2', THREE, { beyondCode: [README] }),
      ]),
      ctx(),
    );
    expect(reason).toMatch(
      /^Phase P1's beyondCode carries an entry not on the planning triage's list: "Final checklist gate over the diff\."/,
    );
    expect(reason).toContain(`BC1 "${ROLLOUT}"; BC2 "${README}"`);
    expect(reason).toMatch(/re-submit\.$/);
  });

  it('refuses an id that reached it unexpanded — a hand-written result.json skips normalise', () => {
    const reason = releasePlanGateReason(
      plan([phase('P1', THREE, { beyondCode: ['BC1'] }), phase('P2', THREE)]),
      ctx(),
    );
    expect(reason).toMatch(/carries an entry not on the planning triage's list: "BC1"/);
  });

  it('refuses any entry when the triage named none, and says so', () => {
    const reason = releasePlanGateReason(
      plan([phase('P1', THREE, { beyondCode: [README] }), phase('P2', THREE)]),
      ctx({ beyondCodeList: [] }),
    );
    expect(reason).toMatch(
      /^Phase P1 carries work beyond code the planning triage never named: "Update the README/,
    );
    expect(reason).toContain('The triage named none');
  });

  it('keeps R9: a plan that carries none of the listed entries is refused', () => {
    const reason = releasePlanGateReason(plan([phase('P1', THREE), phase('P2', THREE)]), ctx());
    expect(reason).toMatch(/named work beyond code — BC1, BC2 — that no phase carries/);
  });

  // 08: every listed entry lands in some phase, not just any one of them.
  it('refuses a plan that places some listed entries and drops the rest', () => {
    const reason = releasePlanGateReason(
      plan([phase('P1', THREE, { beyondCode: [ROLLOUT] }), phase('P2', THREE)]),
      ctx(),
    );
    expect(reason).toBe(
      'The planning triage named work beyond code — BC2 — that no phase carries. Put each entry, by id, in the phase that owns the work, then re-submit.',
    );
  });
});

// ── CR-3 through the real submit gate ──────────────────────────────────────

const RECORD_ID = 'record-1';

function seededStore() {
  const store = createInMemoryStore();
  const now = new Date('2026-09-25T00:00:00.000Z');
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'release_planner',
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
  return store;
}

function toolContext(): SessionToolContext {
  return {
    callId: 'call-1',
    emitEvent: () => {
      // The release plan's submit emits nothing these tests read.
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
  };
}

// The submit tool wrapped in the real `gateSubmit` — repair, `normalise`,
// parse, gate — with every refusal collected.
function gatedSubmit(gateCtx: ReleasePlanGateContext) {
  const config = releasePlanContract.buildTools({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-x',
    activityRecordId: RECORD_ID,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(seededStore()),
    priorOutputs: {},
  });
  const submit = config.sessionTools.tools.find((t) => t.name === releasePlanContract.submitTool);
  if (submit === undefined) throw new Error('no submit_release_plan tool');
  const refused: string[] = [];
  const gated = gateSubmit(submit, releasePlanContract, gateCtx, (_rejection, reason) => {
    refused.push(reason);
    return Promise.resolve();
  });
  return {
    call: (sent: Record<string, unknown>) => gated.handler(sent, toolContext()),
    refused,
    submitted: () => config.state.submitted(),
  };
}

describe("CR-3's plan through the real submit gate", () => {
  const triage = fixture('triage/cr-3-planning-triage.json');
  const stored = submitReleasePlanSchema.parse(fixture('release-plan/cr-3-release-plan.json'));
  const listed = triageBeyondCode({ planning_triage: { payload: triage } });
  const triagePhases = triage['phases'] as { id: string; satisfies: string[] }[];
  const covered = [...new Set(triagePhases.flatMap((p) => p.satisfies))];

  function cr3Ctx(): ReleasePlanGateContext {
    return {
      requirementIds: covered,
      detailedDesignTold: false,
      designFiles: [],
      beyondCodeList: listed,
      beyondCodeSource: 'planning_triage',
      riskIds: [],
      planningConditions: [],
      listing: null,
      documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    };
  }

  function textsFor(triagePhaseId: string): string[] {
    return listed.filter((e) => e.hint === `triage ${triagePhaseId}`).map((e) => e.text);
  }

  // What CR-3's planner sends now: each triage entry by id, in the phase the
  // triage named it for. `closeout` had none, so it keeps the two lines the
  // planner invented for it.
  function asIds(sent: SubmitReleasePlanInput): Record<string, unknown> {
    return {
      ...sent,
      phases: sent.phases.map((p) => {
        const ids = listed.filter((e) => e.hint === `triage ${p.id}`).map((e) => e.id);
        return ids.length === 0 ? p : { ...p, beyondCode: ids };
      }),
    };
  }

  const withoutCloseout: SubmitReleasePlanInput = {
    ...stored,
    phases: stored.phases.filter((p) => p.id !== 'closeout'),
  };

  it('numbers its seven entries: BC1-BC5 for server-core, BC6-BC7 for web-ui', () => {
    expect(listed.map((e) => e.id)).toEqual(['BC1', 'BC2', 'BC3', 'BC4', 'BC5', 'BC6', 'BC7']);
    expect(textsFor('server-core')).toHaveLength(5);
    expect(textsFor('web-ui')).toHaveLength(2);
  });

  it('refuses the files-less closeout, as the planner now sends it', async () => {
    const gate = gatedSubmit(cr3Ctx());
    // Every finding in one denial (design-review-convergence 7.6): R7's comes first.
    await expect(gate.call(asIds(stored))).rejects.toThrow(/\n1\. Phase closeout names no files\./);
    expect(gate.refused).toHaveLength(1);
    expect(gate.submitted()).toBeUndefined();
  });

  // 06 sample 10: with closeout merged away the plan is a layer split — server, then web — with
  // no reason named for the boundary, and the web phase names no test. Sample 11
  // (`phase-rules.spec.ts`) is the same plan with both fixed.
  it('refuses it with closeout merged away: no split reason, and web-ui has no test', async () => {
    const gate = gatedSubmit(cr3Ctx());
    await expect(gate.call(asIds(withoutCloseout))).rejects.toThrow(/fails 2 checks/);
    expect(gate.refused[0]).toContain(
      '1. A plan of 2 phases names why each is a phase of its own, and server-core, web-ui do not.',
    );
    expect(gate.refused[0]).toMatch(/2\. Phase web-ui changes code \([^)]+\) and names no test\./);
    expect(gate.submitted()).toBeUndefined();
  });

  it('refuses the entries CR-3’s planner re-worded, and names the list', async () => {
    const gate = gatedSubmit(cr3Ctx());
    await expect(gate.call({ ...withoutCloseout })).rejects.toThrow(
      /\n\d\. Phase server-core's beyondCode carries entries not on the planning triage's list: /,
    );
    // The re-worded entries leave the listed ones they replaced unplaced (08).
    expect(gate.refused[0]).toMatch(
      /\n\d\. The planning triage named work beyond code — BC4, BC5 — that no phase carries\./,
    );
    expect(gate.refused[0]).toContain(`BC1 "${textsFor('server-core')[0] ?? ''}"`);
  });
});
