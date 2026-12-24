// The `developer@1` contract (claude-5-prompt-alignment Phase 4.1) — the
// first WRITING structured contract.
//
// Three things are worth pinning here that the shared conformance suite
// cannot say on this contract's behalf:
//
//  1. the tool surface, because this is the one contract that must KEEP
//     Write/Edit/Bash, and the read-only denylist every other contract sets
//     would silently disarm the coder;
//  2. the gate rules, one test each, including the tri-state that must not
//     turn a failed snapshot into a denial;
//  3. `toOutput`, because everything downstream of the coder — `touchedAreas`,
//     the level the code map demands, the reviewer's file list — reads keys
//     hoisted to the TOP LEVEL out of plain JSON, and the fenced-block path
//     used to be the only thing producing them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SubmitFileChangesInput, SubmittedFileChange } from '@rogo/api-schemas';
import { flatLegacyView, submitFileChangesSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RAW_GIT_AND_SHELL_EDIT_RULES } from '../../../src/agent-execution/core/domain/shell-command-rules.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import {
  developerGateFindings,
  developerGateReason,
} from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { builtInTools } from '../../../src/change-requests/core/structured-contract/build-config.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  DEVELOPER_TOOLS,
  DraftState,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

const PRESENT = new Set(['README.md', 'src/a.ts']);

function ctx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
  return {
    listing: listingOf(PRESENT),
    pathExists: (rel) => PRESENT.has(rel),
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    plannedStepIds: [],
    draft: null,
    ...overrides,
  };
}

function change(overrides: Partial<SubmittedFileChange> = {}): SubmittedFileChange {
  return {
    filePath: 'src/a.ts',
    operation: 'modify',
    isTest: false,
    summary: ['Handled the null case.'],
    ...overrides,
  };
}

function payload(changes: SubmittedFileChange[] = [change()]): SubmitFileChangesInput {
  return submitFileChangesSchema.parse({
    summary: ['The endpoint now rejects an empty body instead of throwing.'],
    fileChanges: changes,
  });
}

describe('submitFileChangesSchema', () => {
  it('keeps the shape the fenced block carried', () => {
    const parsed = submitFileChangesSchema.parse({
      summary: ['s'],
      fileChanges: [
        { filePath: 'src/foo/bar.ts', operation: 'modify', isTest: false, summary: ['why'] },
        { filePath: 'src/foo/bar.spec.ts', operation: 'create', isTest: true, summary: ['tests'] },
      ],
    });
    expect(parsed.fileChanges[0]).toEqual({
      filePath: 'src/foo/bar.ts',
      operation: 'modify',
      isTest: false,
      summary: ['why'],
    });
  });

  it('takes an empty change list — the gate, which knows the tree, refuses a phase that changed nothing', () => {
    const parsed = submitFileChangesSchema.parse({ summary: ['s'] });
    expect(parsed.fileChanges).toEqual([]);
    expect(
      developerGateFindings(parsed, ctx({ phaseWork: null })).map((finding) => finding.code),
    ).toContain('no_changes');
  });

  it('refuses an operation the parser never had a meaning for', () => {
    expect(
      submitFileChangesSchema.safeParse({
        summary: ['s'],
        fileChanges: [{ filePath: 'a.ts', operation: 'rename', isTest: false, summary: ['x'] }],
      }).success,
    ).toBe(false);
  });
});

describe('developerGateReason', () => {
  it('allows a report whose changed files were all in the worktree', () => {
    expect(developerGateReason(payload(), ctx())).toBeNull();
  });

  it('allows a create for a path the worktree does not have — the run made it', () => {
    expect(
      developerGateReason(
        payload([change({ filePath: 'src/new.ts', operation: 'create' })]),
        ctx(),
      ),
    ).toBeNull();
  });

  it('denies a modify of a path that was never in the worktree', () => {
    const reason = developerGateReason(
      payload([change({ filePath: 'src/ghost.ts', operation: 'modify' })]),
      ctx(),
    );
    expect(reason).toContain('src/ghost.ts');
    expect(reason).toContain("the operation is 'create'");
  });

  it('denies a delete of a path that was never in the worktree', () => {
    expect(
      developerGateReason(
        payload([change({ filePath: 'src/ghost.ts', operation: 'delete' })]),
        ctx(),
      ),
    ).toContain('src/ghost.ts');
  });

  // The tri-state. "We failed to look" is not evidence the path is invented,
  // and denying on it would turn a filesystem hiccup into a correction the
  // model cannot satisfy.
  it('checks nothing when the worktree snapshot could not be taken', () => {
    expect(
      developerGateReason(
        payload([change({ filePath: 'src/ghost.ts', operation: 'modify' })]),
        ctx({ listing: null, pathExists: null }),
      ),
    ).toBeNull();
  });

  it('denies the same file listed twice', () => {
    const reason = developerGateReason(
      payload([change(), change({ summary: ['and again'] })]),
      ctx(),
    );
    expect(reason).toContain('src/a.ts');
    expect(reason).toContain('listed more than once');
  });

  it('denies an absolute path and one that climbs out of the worktree', () => {
    expect(developerGateReason(payload([change({ filePath: '/etc/passwd' })]), ctx())).toContain(
      'repository-relative',
    );
    expect(
      developerGateReason(payload([change({ filePath: '../other-repo/x.ts' })]), ctx()),
    ).toContain('repository-relative');
  });

  it("treats './src/a.ts' as the file it names", () => {
    expect(developerGateReason(payload([change({ filePath: './src/a.ts' })]), ctx())).toBeNull();
  });

  // one-citation-reader-and-shared-helpers 4.6: one path rule (`normalizeRepoPath`) and one lookup.
  it('reads `src\\a.ts`, `src//a.ts` and ` src/a.ts ` as the file `src/a.ts`', () => {
    for (const filePath of [String.raw`src\a.ts`, 'src//a.ts', ' src/a.ts ', './/src/a.ts']) {
      expect(developerGateReason(payload([change({ filePath })]), ctx()), filePath).toBeNull();
    }
  });

  it('refuses a drive, an absolute path and `..` as not repository-relative, and only that', () => {
    for (const filePath of [String.raw`C:\src\a.ts`, '/src/a.ts', 'src/../a.ts', '..']) {
      const findings = developerGateFindings(payload([change({ filePath })]), ctx());
      expect(
        findings.map((finding) => finding.code),
        filePath,
      ).toEqual(['path_not_repo_relative']);
    }
  });

  it('refuses a modified path the listing does not have, normalised first', () => {
    const reason = developerGateReason(
      payload([change({ filePath: String.raw`src\ghost.ts`, operation: 'modify' })]),
      ctx(),
    );
    expect(reason).toContain('no such file was in the worktree');
    // Under a folder the snapshot does not walk: not known either way, never refused.
    expect(
      developerGateReason(
        payload([change({ filePath: 'node_modules/x/index.js', operation: 'modify' })]),
        ctx({ listing: listingOf(PRESENT, { node_modules: 'directory' }, ['node_modules']) }),
      ),
    ).toBeNull();
  });
});

describe('the developer tool surface', () => {
  it('keeps the write tools the coder needs, and refuses raw git and in-place edits (12.2)', () => {
    const surface = builtInTools(developerContract.allowedTools);
    expect(surface).toEqual(DEVELOPER_TOOLS);
    expect(developerContract.disallowedTools).toEqual([...RAW_GIT_AND_SHELL_EDIT_RULES]);
    expect(developerContract.writesWorktree).toBe(true);
  });

  it('offers the submit tool by wire name and hosts it', () => {
    const wire = toolWireName(developerContract.serverName, developerContract.submitTool);
    expect(wire).toBe('mcp__rogo_developer__submit_file_changes');
    expect(developerContract.allowedTools).toContain(wire);

    const store = createInMemoryStore();
    const config = developerContract.buildTools({
      worktreePath: '/nonexistent',
      crDocsDir: '/nonexistent/_rogo/change-requests/CR-1-x',
      activityRecordId: 'rec-1',
      changeRequestId: 'cr-1',
      phaseId: 'phase-1',
      planPhaseId: 'P1',
      persister: new FakeArtifactPersister(store),
      priorOutputs: {},
    });
    // The running confirmation (a phase's run only), the terminal submit, and (15-functional-domain-gates) the coder's
    // functional area tools (and functional-area-unused-entry-fixable 1.1's settle) — each also allowed by wire name.
    expect(config.sessionTools.tools.map((t) => t.name)).toEqual([
      'report_step',
      'submit_file_changes',
      'write_functional_area',
      'add_touched_functional_area',
      'settle_functional_area',
    ]);
    expect(developerContract.allowedTools).toEqual(
      expect.arrayContaining([
        'mcp__rogo_developer__write_functional_area',
        'mcp__rogo_developer__add_touched_functional_area',
        'mcp__rogo_developer__settle_functional_area',
      ]),
    );
  });
});

describe('developer toOutput', () => {
  it('hoists fileChanges and the areas the change landed in', () => {
    const p = payload([
      change(),
      change({ filePath: 'src/a.spec.ts', operation: 'create', isTest: true }),
    ]);
    // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6).
    const out = flatLegacyView(developerContract.toOutput(p, ctx()));
    expect(out['shape']).toBe('structured');
    expect(out['contractId']).toBe('developer@1');
    expect(out['fileChanges']).toEqual(p.fileChanges);
    // No area map in this fixture, so every file is unclaimed — said out loud
    // rather than left absent, which is what stops an unmapped repo silently
    // earning the L1 discount.
    expect(out['touchedAreas']).toEqual(['unclaimed']);
    // Absent means "nothing to say", never a de-escalation.
    expect(out['assuranceLevel']).toBeUndefined();
    expect(out['summary']).toContain('2 file(s) changed');
  });
});

describe('developer render', () => {
  it('writes one change document inside the CR docs, tests first', () => {
    const artifacts = developerContract.render(
      payload([
        change({ filePath: 'src/a.ts' }),
        change({ filePath: 'src/a.spec.ts', operation: 'create', isTest: true }),
      ]),
      { crNumber: 7, crSlug: 'thing', crTitle: 'Thing', degraded: false, today: '2026-09-03' },
      ctx(),
    );
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.relativePath).toBe(
      '_rogo/change-requests/CR-7-thing/implementation/changes.md',
    );
    const body = artifacts[0]?.content ?? '';
    expect(body.indexOf('src/a.spec.ts')).toBeLessThan(body.indexOf('src/a.ts`'));
    expect(body).toContain('1 of 2 file(s) are tests.');
  });

  // A per-file summary is a list; the table cell joins its entries with
  // `<br>` AFTER escaping each one, so the tag survives and a pipe does not
  // split the row.
  it('joins a per-file summary with <br>, escaping each entry but not the tag', () => {
    const artifacts = developerContract.render(
      payload([change({ summary: ['Guards the null case.', 'Keeps a | b apart.'] })]),
      { crNumber: 7, crSlug: 'thing', crTitle: 'Thing', degraded: false, today: '2026-09-03' },
      ctx(),
    );
    const body = artifacts[0]?.content ?? '';
    expect(body).toContain(String.raw`| Guards the null case.<br>Keeps a \| b apart. |`);
  });
});

// The gate context is the contract's ONE piece of I/O, and both halves of it
// are read by something: the snapshot by the gate, the area index by the
// hoist. A real (tiny) worktree, so the tri-state is exercised for what it
// actually means rather than for a stubbed predicate.
function gateInput(worktreePath: string): GateContextInput {
  return {
    worktreePath,
    crDocsDir: `${worktreePath}/_rogo/change-requests/CR-1-x`,
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-1',
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
    phaseId: null,
    planPhaseId: null,
    stepParameters: {},
  };
}

describe('developer buildGateContext', () => {
  let worktree: string;
  beforeEach(() => {
    worktree = mkdtempSync(`${tmpdir()}/rogo-developer-`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this test created
    mkdirSync(`${worktree}/src`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this test created
    writeFileSync(`${worktree}/src/a.ts`, 'export const a = 1;\n');
  });
  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
  });

  it('sees the files that were there before the run', async () => {
    const gateCtx = await developerContract.buildGateContext(gateInput(worktree));
    expect(gateCtx.pathExists?.('src/a.ts')).toBe(true);
    expect(gateCtx.pathExists?.('src/b.ts')).toBe(false);
    expect(gateCtx.listing?.entries.get('src/a.ts')).toBe('file');
    expect(gateCtx.listing?.entries.get('src')).toBe('directory');
  });

  it('answers null — not false — for a worktree it could not read', async () => {
    const gateCtx = await developerContract.buildGateContext(gateInput('/nonexistent/worktree'));
    expect(gateCtx.pathExists).toBeNull();
    expect(gateCtx.listing).toBeNull();
  });
});

// The canned host must satisfy the same final-status rule as a real model.
describe('developerContract — the Null path submits every planned final status', () => {
  it('is refused when nothing was submitted', () => {
    const gateCtx = ctx({ plannedStepIds: ['S1'], draft: null });
    expect(developerGateReason(payload(), gateCtx)).toMatch(/have not been reported/);
  });

  it('live canned reports alone do not settle the final submission', () => {
    const draft = new DraftState<SubmitFileChangesInput>('developer@1');
    const gateCtx = ctx({ plannedStepIds: ['S1', 'S2'], draft });
    const calls = developerContract.nullToolCalls?.('full', gateCtx) ?? [];
    expect(calls.map((call) => call.input['step'])).toEqual(['S1', 'S2']);
    for (const call of calls) draft.recordToolCall(call.tool, call.input);
    expect(developerGateReason(payload(), gateCtx)).toMatch(/S1, S2/);
  });

  it.each([
    'minimal',
    'full',
  ] as const)('the %s canned payload carries final steps and passes its gate', (scenario) => {
    const gateCtx = ctx({ plannedStepIds: ['S1', 'S2'], draft: null });
    const canned = developerContract.nullPayload(scenario, gateCtx);
    expect(canned.steps).toEqual([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
    ]);
    expect(developerGateReason(canned, gateCtx)).toBeNull();
  });

  it('records no live steps and submits an explicit empty list at CR level', () => {
    const gateCtx = ctx({ plannedStepIds: [] });
    expect(developerContract.nullToolCalls?.('full', gateCtx)).toEqual([]);
    expect(developerContract.nullPayload('full', gateCtx).steps).toEqual([]);
  });
});

// ── the CR functional area list on the developer gate (15-functional-domain-gates, 15.8) ──

async function mapped(): Promise<DeveloperGateContext['areaIndex']> {
  const files: Record<string, string> = {
    '_rogo/functional-area-list.yaml':
      'functionalAreas:\n  - id: arithmetic\n    name: A\n    purpose: A.\n  - id: reporting\n    name: R\n    purpose: R.\nhubs: []\n',
    '_rogo/policy.yaml': 'functionalAreas: [arithmetic]\n',
    'src/report/_rogo/policy.yaml': 'functionalAreas: [reporting]\n',
  };
  return compileAreaIndexFromFiles(Object.keys(files), (p) =>
    Promise.resolve(new Map(Object.entries(files)).get(p) ?? null),
  );
}

// Stuck-gates 1.3: every blocking developer rule has a concrete repair accepted by the whole
// developer gate. The CR-18 merge/scope/ledger sequence is in revise-carry-invariant.spec.ts.
describe('developer refusals always have an accepted repair', () => {
  const SPEC = 'test/a.spec.ts';
  const steps = { plannedStepIds: ['S1'] };
  const done = { step: 'S1', status: 'done' as const };
  const cases: {
    code: string;
    bad: SubmitFileChangesInput;
    fixed: SubmitFileChangesInput;
    context?: Partial<DeveloperGateContext>;
  }[] = [
    { code: 'duplicate_path', bad: payload([change(), change()]), fixed: payload() },
    {
      code: 'path_not_repo_relative',
      bad: payload([change({ filePath: '../a.ts' })]),
      fixed: payload(),
    },
    {
      code: 'changed_path_absent',
      bad: payload([change({ filePath: 'src/new.ts' })]),
      fixed: payload([change({ filePath: 'src/new.ts', operation: 'create' })]),
    },
    {
      code: 'step_unknown',
      bad: { ...payload(), steps: [{ step: 'X', status: 'done' }] },
      fixed: { ...payload(), steps: [done] },
      context: steps,
    },
    {
      code: 'step_listed_twice',
      bad: { ...payload(), steps: [done, done] },
      fixed: { ...payload(), steps: [done] },
      context: steps,
    },
    {
      code: 'step_blocked_without_reason',
      bad: { ...payload(), steps: [{ step: 'S1', status: 'blocked' }] },
      fixed: {
        ...payload(),
        steps: [{ step: 'S1', status: 'blocked', note: 'The upstream API is missing.' }],
      },
      context: steps,
    },
    {
      code: 'steps_unreported',
      bad: payload(),
      fixed: { ...payload(), steps: [done] },
      context: steps,
    },
    {
      code: 'deferred_spec_not_a_spec',
      bad: { ...payload(), deferredSpecs: ['src/a.ts'] },
      fixed: payload(),
    },
    {
      code: 'deferred_spec_path_unsafe',
      bad: { ...payload(), deferredSpecs: ['src/(marketing)/a.spec.ts'] },
      fixed: payload(),
    },
    {
      code: 'deferred_spec_not_in_diff',
      bad: { ...payload(), deferredSpecs: [SPEC] },
      fixed: {
        ...payload([change(), change({ filePath: SPEC, operation: 'create', isTest: true })]),
        deferredSpecs: [SPEC],
      },
    },
    {
      code: 'design_change_outside_final_fix',
      bad: { ...payload(), needsDesignChange: 'API missing.' },
      fixed: {
        ...payload(),
        steps: [{ step: 'S1', status: 'blocked', note: 'The design needs an API.' }],
      },
      context: steps,
    },
  ];
  for (const test of cases) {
    it(test.code, () => {
      const context = ctx(test.context);
      expect(developerGateFindings(test.bad, context).map((finding) => finding.code)).toContain(
        test.code,
      );
      expect(developerGateReason(test.fixed, context)).toBeNull();
    });
  }

  it('functional area reach, creation and unused-list refusals have accepted repairs', async () => {
    const areaIndex = await mapped();
    const arithmetic = {
      status: 'existing' as const,
      functionalAreaId: 'arithmetic',
      role: 'primary' as const,
      reason: 'r',
    };
    const reporting = {
      status: 'existing' as const,
      functionalAreaId: 'reporting',
      role: 'touched' as const,
      reason: 'r',
    };
    const rounding = {
      status: 'new' as const,
      functionalAreaId: 'rounding',
      role: 'touched' as const,
      reason: 'r',
      name: 'Rounding',
      purpose: 'Rounds.',
      parent: 'arithmetic',
      crossCutting: false,
      dir: 'src/rounding',
    };
    const reach = payload([change({ filePath: 'src/report/r.ts', operation: 'create' })]);
    expect(
      developerGateFindings(reach, ctx({ areaIndex, functionalAreaList: [arithmetic] })).map(
        (f) => f.code,
      ),
    ).toContain('functional_area_reach_unlisted');
    expect(
      developerGateReason(reach, ctx({ areaIndex, functionalAreaList: [arithmetic, reporting] })),
    ).toBeNull();
    const context = ctx({
      areaIndex,
      functionalAreaList: [arithmetic, rounding],
      phaseCreates: ['rounding'],
    });
    const creation = payload([change({ filePath: 'src/rounding/a.ts', operation: 'create' })]);
    expect(developerGateFindings(creation, context).map((f) => f.code)).toContain(
      'planned_functional_area_missing',
    );
    expect(
      developerGateReason(
        payload([
          ...creation.fileChanges,
          change({ filePath: '_rogo/functional-area-list.yaml', operation: 'create' }),
          change({ filePath: 'src/rounding/_rogo/policy.yaml', operation: 'create' }),
        ]),
        context,
      ),
    ).toBeNull();
    const unused = ctx({
      areaIndex,
      finalFix: true,
      functionalAreaList: [arithmetic, reporting],
      crAreaFacts: { changed: ['src/a.ts'], index: areaIndex, baseIndex: areaIndex },
    });
    expect(developerGateFindings(payload(), unused).map((f) => f.code)).toContain(
      'functional_area_listed_unused',
    );
    expect(
      developerGateReason(
        {
          ...payload(),
          needsDesignChange: 'The design assigned reporting, but no reporting code is needed.',
        },
        unused,
      ),
    ).toBeNull();
  });
});

describe('the developer gate on the functional area list', () => {
  const ROUNDING = {
    status: 'new' as const,
    functionalAreaId: 'rounding',
    role: 'touched' as const,
    reason: 'r',
    name: 'Rounding',
    purpose: 'Rounds.',
    parent: 'arithmetic',
    crossCutting: false,
    dir: 'src/rounding',
  };
  const ARITHMETIC = {
    status: 'existing' as const,
    functionalAreaId: 'arithmetic',
    role: 'primary' as const,
    reason: 'r',
  };

  it('functional_area_reach_unlisted: a code file in a functional area the list does not cover', async () => {
    const areaIndex = await mapped();
    const list = { areaIndex, functionalAreaList: [ARITHMETIC, ROUNDING] };
    const reach = payload([
      change({ filePath: 'src/a.ts' }),
      change({ filePath: 'src/report/r.ts', operation: 'create' }),
      change({ filePath: 'src/rounding/round.ts', operation: 'create' }),
      change({ filePath: '_rogo/change-requests/CR-1-x/notes.md', operation: 'create' }),
      change({ filePath: 'pnpm-lock.yaml', operation: 'create' }),
    ]);
    const reason = developerGateReason(reach, ctx(list));
    expect(reason).toContain('src/report/r.ts → reporting');
    expect(reason).toContain('add_touched_functional_area');
    expect(reason).not.toContain('src/rounding/round.ts');
    expect(reason).not.toContain('src/a.ts');
    // Covered once the list names it; skipped on a CR the list does not gate and with no map.
    const touched = {
      status: 'existing' as const,
      functionalAreaId: 'reporting',
      role: 'touched' as const,
      reason: 'a caller',
    };
    expect(
      developerGateReason(
        reach,
        ctx({ ...list, functionalAreaList: [ARITHMETIC, ROUNDING, touched] }),
      ),
    ).toBeNull();
    expect(developerGateReason(reach, ctx({ areaIndex, functionalAreaList: null }))).toBeNull();
    expect(developerGateReason(reach, ctx({ functionalAreaList: [ARITHMETIC] }))).toBeNull();
  });

  it('planned_functional_area_missing (early copy): the phase’s new functional area without its map files', async () => {
    const areaIndex = await mapped();
    const context = ctx({
      areaIndex,
      functionalAreaList: [ARITHMETIC, ROUNDING],
      phaseCreates: ['rounding'],
    });
    const without = payload([change({ filePath: 'src/rounding/round.ts', operation: 'create' })]);
    const reason = developerGateReason(without, context);
    expect(reason).toContain(
      'rounding: _rogo/functional-area-list.yaml, src/rounding/_rogo/policy.yaml',
    );
    expect(reason).toContain('write_functional_area');
    const withFiles = payload([
      change({ filePath: 'src/rounding/round.ts', operation: 'create' }),
      change({ filePath: '_rogo/functional-area-list.yaml', operation: 'create' }),
      change({ filePath: 'src/rounding/_rogo/policy.yaml', operation: 'create' }),
    ]);
    expect(developerGateReason(withFiles, context)).toBeNull();
    // A phase that creates nothing, or a CR the list does not gate, is held to nothing.
    expect(developerGateReason(without, ctx({ ...context, phaseCreates: [] }))).toBeNull();
    expect(developerGateReason(without, ctx({ ...context, functionalAreaList: null }))).toBeNull();
  });
});
