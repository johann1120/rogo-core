// Intake classification, pinned before the functional-area hierarchy changes it
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 0.2). A change request's scope
// today is the analyst's classification: at least one `primary` plus any `touched` functional
// areas, each id checked against a FLAT list of the ids the repository's code map declares. Later
// phases let a change request point at any depth; a pin here that a phase changes on purpose says
// which phase, and the phase says why.
//
// Proven elsewhere, not repeated: the no-primary text and the rule order
// (assessment-gate.spec.ts), two primaries pass and an unknown id bounces
// (assessment-tools.spec.ts), the reader and its demotion (cr-areas.spec.ts), the correction's
// patches (cr-areas-edit.spec.ts), the route's main cases and a correction through the route
// read back on a redone intake, with a parent and child both primary and into a step's documents
// (integration/cr-areas.int.spec.ts), the prompt with hand-written area lines
// (intake-prompt-baseline.spec.ts).
//
//   the assessment gate's area rule  — typed findings, a flat id check, an empty list
//   cr-intake's per-CR area rule     — the live classifier, each CR against its repository's list
//   cr-intake on real code maps      — which repositories get an id check; the analyst's list
//   reading a classification         — roles, verbatim ids, which key wins
//   a correction reaches prior outputs — applyAreaEdit merged as the persister merges, read back
//   PATCH /api/change-requests/:id/areas — what the integration spec leaves out
//   the schemas                      — the two roles, the id's length, the list bounds

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a directory this spec just mkdtemp'd. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  assessmentAreaSchema,
  proposedChangeRequestSchema,
  submitAssessmentSchema,
  updateCrAreasBodySchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { nullRequestIntakePayload } from '../../../src/change-requests/core/activities/request-intake/null-payload.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { gateFor } from '../../../src/change-requests/core/cr-intake/gate/index.js';
import type { GateFinding as IntakeFinding } from '../../../src/change-requests/core/cr-intake/gate/rules.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import { FakeIntakeStore } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import {
  type IntakeCheckouts,
  registerIntakeCheckouts,
  resetIntakeCheckouts,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeCheckouts.port.js';
import {
  registerIntakePrompts,
  resetIntakePrompts,
} from '../../../src/change-requests/core/cr-intake/ports/IntakePrompts.port.js';
import {
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import {
  intakeOwner,
  prepareIntakeRun,
  workItemDigest,
} from '../../../src/change-requests/core/cr-intake/run.js';
import { toIntakeResult } from '../../../src/change-requests/core/cr-intake/to-intake-result.js';
import type { Intake } from '../../../src/change-requests/core/cr-intake/types.js';
import {
  applyAreaEdit,
  areasFromPriorOutputs,
} from '../../../src/change-requests/core/domain/cr-areas.js';
import {
  GATE_RULES,
  type GateContext,
  type GateRule,
  renderGateFinding,
  submitGateReason,
} from '../../../src/change-requests/core/intake/assessment/gate.js';
import { AssessmentSessionState } from '../../../src/change-requests/core/intake/assessment/state.js';
import {
  classificationOf,
  recordOf,
} from '../../../src/change-requests/core/pipeline/intake-result-writer.js';
import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  type IFunctionalAreaStore,
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { knownAreaIds } from '../../../src/governance/core/code-map-driven-governance/labels.js';
import { FakeChangeRequestGateway } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import {
  registerWorkItemChangeRequests,
  resetWorkItemChangeRequests,
  type WorkItemChangeRequests,
} from '../../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import type { WorkItemForIntake } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import {
  registerWorkItemReader,
  resetWorkItemReader,
} from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import {
  crOf,
  edited,
  gateContext,
  LEDGERLY,
  LEDGERLY_ADMIN,
  LEDGERLY_MOBILE,
  workItemOf,
} from '../../_helpers/cr-intake.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

// ── The code map every case reads ──────────────────────────────────────────
//
// A parent, its child and grandchild nested in its folder, a sibling, a folder that only adds a
// label (it joins `invoicing`, nothing of its own), and a second folder joining `invoicing`.
const POLICIES: [file: string, yaml: string][] = [
  [
    'server/invoices/_rogo/policy.yaml',
    'functionalArea: invoicing\nname: Invoices\npurpose: Billing the customer.\nfeatures:\n  - Raise an invoice\n  - Send a reminder\n',
  ],
  [
    'server/invoices/pdf/_rogo/policy.yaml',
    'functionalArea: invoice-pdf\nname: Invoice PDF\npurpose: Rendering an invoice.\nparent: invoicing\n',
  ],
  [
    'server/invoices/pdf/fonts/_rogo/policy.yaml',
    'functionalArea: invoice-fonts\nname: Invoice fonts\npurpose: The typefaces an invoice embeds.\nparent: invoice-pdf\n',
  ],
  ['server/invoices/lines/_rogo/policy.yaml', 'purpose: Invoice lines.\n'],
  ['web/invoices/_rogo/policy.yaml', 'functionalArea: invoicing\n'],
  [
    'web/dashboard/_rogo/policy.yaml',
    'functionalArea: dashboard\nname: Dashboard\npurpose: What you are owed.\n',
  ],
];

// A map with nothing in it: a policy file that declares no `functionalArea`.
const NO_AREAS: [file: string, yaml: string][] = [['_rogo/policy.yaml', 'rigor: minimal\n']];

// The ids that map declares, as `declaredAreas` lists them: shallowest folder first, the depth
// of the declared tree (0, 1, 2) playing no part.
const KNOWN = ['invoicing', 'dashboard', 'invoice-pdf', 'invoice-fonts'];

type Areas = { area: string; role: 'primary' | 'touched'; reason: string }[];

function areas(...entries: [area: string, role: 'primary' | 'touched'][]): Areas {
  return entries.map(([area, role]) => ({ area, role, reason: `why ${area}` }));
}

// Intended change (15-functional-domain-gates, 15.3): a proposed change request's areas are
// revision 1 of its functional area list, so the gate demands each one's `status`
// (`functional_area_status_missing`). These are existing functional areas.
function stated(
  ...entries: [area: string, role: 'primary' | 'touched'][]
): (Areas[number] & { status: 'existing' })[] {
  return areas(...entries).map((entry) => ({ ...entry, status: 'existing' as const }));
}

// ── core/intake/assessment/gate.ts — the area rule ─────────────────────────

function areaRule(): GateRule {
  const found = GATE_RULES.find((rule) => rule.name === 'areas');
  if (found === undefined) throw new Error('the gate has no rule named areas');
  return found;
}

// Intended change (15-functional-domain-gates, 15.3): the gate demands every entry's `status`
// (`functional_area_status_missing`), so the gate is handed these as existing functional areas.
// The findings below are unchanged.
function ctx(named: Areas, known?: string[]): GateContext {
  return {
    payload: {
      ...nullRequestIntakePayload('minimal'),
      areas: named.map((entry) => ({ ...entry, status: 'existing' as const })),
    },
    state: new AssessmentSessionState(),
    knownAreaIds: known,
  };
}

describe("the assessment gate's area rule", () => {
  it('finds no primary before it looks at any id', () => {
    expect(areaRule().check(ctx(areas(['ghost', 'touched']), KNOWN))).toEqual({
      rule: 'area_primary',
      count: 0,
    });
  });

  // Step 4.1 rewords it ("functional area", decision 4); a map this small still gets every id.
  it('names every unknown id, in the order given, and the whole declared list', () => {
    const named = areas(
      ['invoicing', 'primary'],
      ['ghost', 'touched'],
      ['invoicing/invoice-pdf', 'touched'],
    );
    const finding = areaRule().check(ctx(named, KNOWN));
    expect(finding).toEqual({
      rule: 'area_unknown',
      unknown: ['ghost', 'invoicing/invoice-pdf'],
      known: KNOWN,
    });
    if (finding === null) return;
    expect(renderGateFinding(finding)).toBe(
      "Unknown functional area id(s): ghost, invoicing/invoice-pdf. Use ids from the code map (invoicing, dashboard, invoice-pdf, invoice-fonts) or 'unmapped', then re-submit.",
    );
  });

  // Phase 4 (4.1, decision 1.3) keeps this: a classification names a functional area at any
  // depth, known when it is in the list, and a path through the tree is not an id. That a parent
  // covers its descendants is a deliberate change recorded in 0.5, made by the readers.
  it('checks ids against a flat list: a parent, a child and a grandchild each pass, in any role', () => {
    for (const id of KNOWN) {
      expect(areaRule().check(ctx(areas([id, 'primary']), KNOWN))).toBeNull();
    }
    const parentAndChildBothPrimary = areas(['invoicing', 'primary'], ['invoice-pdf', 'primary']);
    expect(areaRule().check(ctx(parentAndChildBothPrimary, KNOWN))).toBeNull();
    const grandchildPrimaryParentTouched = areas(
      ['invoice-fonts', 'primary'],
      ['invoicing', 'touched'],
    );
    expect(areaRule().check(ctx(grandchildPrimaryParentTouched, KNOWN))).toBeNull();
  });

  it("passes 'unmapped' against any list, and the same id named twice", () => {
    expect(areaRule().check(ctx(areas(['unmapped', 'primary']), KNOWN))).toBeNull();
    const twice = areas(['invoicing', 'primary'], ['invoicing', 'touched']);
    expect(areaRule().check(ctx(twice, KNOWN))).toBeNull();
    expect(submitGateReason(ctx(twice, KNOWN))).toBeNull();
  });

  // The CR engine hands the gate `[]` for a map with nothing in it (labels.ts `knownAreaIds`);
  // cr-intake does too since step 2.2 (see "cr-intake on real code maps" below). Step 4.1 says
  // so instead of naming an empty list "()".
  it("an empty list is a map with nothing in it: only 'unmapped' passes", () => {
    const finding = areaRule().check(ctx(areas(['invoicing', 'primary']), []));
    expect(finding).toEqual({ rule: 'area_unknown', unknown: ['invoicing'], known: [] });
    if (finding === null) return;
    expect(renderGateFinding(finding)).toBe(
      "Unknown functional area id(s): invoicing. The code map defines no functional areas: use 'unmapped', then re-submit.",
    );
    expect(areaRule().check(ctx(areas(['unmapped', 'primary']), []))).toBeNull();
  });

  it('with no list at all, checks only that one area is primary', () => {
    expect(areaRule().check(ctx(areas(['ghost', 'primary'])))).toBeNull();
    expect(areaRule().check(ctx(areas(['ghost', 'touched'])))).toEqual({
      rule: 'area_primary',
      count: 0,
    });
  });
});

// ── core/cr-intake/gate/per-cr.ts — the live classifier's area rule ───────

function areaFindings(findings: IntakeFinding[]): IntakeFinding[] {
  return findings.filter((finding) => finding.rule.startsWith('area_'));
}

describe("cr-intake's per-change-request area rule", () => {
  // Step 4.1 rewords both messages ("functional area", decision 4).
  it('is the assessment rule, per change request, its message without "then re-submit"', () => {
    const workItem = workItemOf('request');
    const ctx = gateContext(workItem, { knownAreaIds: new Map([[LEDGERLY, KNOWN]]) });
    const passing = nullProposal('one_cr', workItem);
    expect(gateFor('request')(passing, ctx)).toEqual([]);

    const noPrimary = edited(passing, (p) => {
      crOf(p, 'C1').areas = stated(['invoicing', 'touched']);
    });
    expect(areaFindings(gateFor('request')(noPrimary, ctx))).toEqual([
      {
        where: 'C1',
        rule: 'area_primary',
        message:
          "areas must name at least one PRIMARY functional area (got 0). Mark the functional area(s) the change is really about 'primary' and the rest 'touched'.",
      },
    ]);

    const unknown = edited(passing, (p) => {
      crOf(p, 'C1').areas = stated(['invoice-fonts', 'primary'], ['ghost', 'touched']);
    });
    expect(areaFindings(gateFor('request')(unknown, ctx))).toEqual([
      {
        where: 'C1',
        rule: 'area_unknown',
        message:
          "Unknown functional area id(s): ghost. Use ids from the code map (invoicing, dashboard, invoice-pdf, invoice-fonts) or 'unmapped'.",
      },
    ]);
  });

  it("checks each change request against its own repository's list; one with no list, not at all", () => {
    const workItem = workItemOf('epic');
    const proposal = edited(nullProposal('epic_two_crs', workItem), (p) => {
      crOf(p, 'C1').areas = stated(['admin-reports', 'primary']);
      crOf(p, 'C2').areas = stated(['invoicing', 'primary']);
    });
    expect(proposal.changeRequests.map((cr) => [cr.key, cr.repositoryId])).toEqual([
      ['C1', LEDGERLY],
      ['C2', LEDGERLY_ADMIN],
    ]);

    const bothMapped = gateContext(workItem, {
      knownAreaIds: new Map([
        [LEDGERLY, KNOWN],
        [LEDGERLY_ADMIN, ['admin-reports']],
      ]),
    });
    expect(
      areaFindings(gateFor('epic')(proposal, bothMapped)).map((f) => [f.where, f.rule]),
    ).toEqual([
      ['C1', 'area_unknown'],
      ['C2', 'area_unknown'],
    ]);

    const adminUnmapped = gateContext(workItem, {
      knownAreaIds: new Map([
        [LEDGERLY, KNOWN],
        [LEDGERLY_ADMIN, undefined],
      ]),
    });
    expect(
      areaFindings(gateFor('epic')(proposal, adminUnmapped)).map((f) => [f.where, f.rule]),
    ).toEqual([['C1', 'area_unknown']]);
  });
});

// ── core/cr-intake/{contract,run,prompt}.ts — on code maps compiled from disk ──

function unused(): Promise<never> {
  return Promise.reject(new Error('not used by this spec'));
}

describe('cr-intake on real code maps', () => {
  let root: string;
  const DIRS = new Map([
    [LEDGERLY, 'ledgerly'],
    [LEDGERLY_ADMIN, 'ledgerly-admin'],
    [LEDGERLY_MOBILE, 'ledgerly-mobile'],
  ]);
  // Mapped; a map with nothing in it; no policy file at all.
  const PINNED = {
    [LEDGERLY]: 'a'.repeat(40),
    [LEDGERLY_ADMIN]: 'b'.repeat(40),
    [LEDGERLY_MOBILE]: 'c'.repeat(40),
  };

  async function writeRepository(name: string, files: [string, string][]): Promise<void> {
    await mkdir(path.join(root, name), { recursive: true });
    await writeFile(path.join(root, name, 'README.md'), `# ${name}\n`, 'utf8');
    for (const [file, yaml] of files) {
      await mkdir(path.join(root, name, path.dirname(file)), { recursive: true });
      await writeFile(path.join(root, name, file), yaml, 'utf8');
    }
  }

  function dirOf(repositoryId: string): string {
    const name = DIRS.get(repositoryId);
    if (name === undefined) throw new Error(`no checkout for ${repositoryId}`);
    return path.join(root, name);
  }

  // The checkouts the analyst reads, already on disk: `prepare` names them, nothing else runs.
  function checkoutsOnDisk(): IntakeCheckouts {
    return {
      pin: unused,
      prepare: (_intakeId, pins) =>
        Promise.resolve({
          root,
          dirs: pins.map((pin) => ({
            repositoryId: pin.repositoryId,
            name: path.basename(dirOf(pin.repositoryId)),
            path: dirOf(pin.repositoryId),
          })),
          files: [],
        }),
      release: unused,
      behind: unused,
      sweep: unused,
    };
  }

  const workItem: WorkItemForIntake = workItemOf('request', {
    repositories: [...DIRS].map(([id, name]) => ({ id, name, defaultBranch: 'main' })),
    otherRepositories: [],
  });
  let intake: Intake;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'intake-classification-'));
    await writeRepository('ledgerly', POLICIES);
    await writeRepository('ledgerly-admin', NO_AREAS);
    await writeRepository('ledgerly-mobile', []);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const store = new FakeIntakeStore();
    registerIntakeStore(store);
    registerIntakeCheckouts(checkoutsOnDisk());
    registerWorkItemReader({
      detail: () => Promise.resolve(null),
      get: () => Promise.resolve(structuredClone(workItem)),
      similar: () => Promise.resolve([]),
      list: () => Promise.resolve([]),
      workAround: () => Promise.resolve({ comesAfter: [], comesBefore: [], openInProjects: [] }),
    });
    registerWorkItemChangeRequests({
      ofWorkItem: () => Promise.resolve([]),
      planOf: () => Promise.resolve(null),
    } as unknown as WorkItemChangeRequests);
    registerChangeRequestGateway(new FakeChangeRequestGateway());
    registerFunctionalAreaStore({
      get: () => Promise.resolve(null),
    } as unknown as IFunctionalAreaStore);
    registerIntakePrompts({
      base: () => Promise.resolve('You are the intake analyst.\n'),
      block: (name) => Promise.resolve(`<block:${name}>\n`),
    });
    intake = await store.create({
      customerId: workItem.customerId,
      workItemId: workItem.id,
      workItemRef: workItem.displayNumber,
      kind: 'request',
      doneWhen: workItem.doneWhen,
      workItemVersion: new Date(workItem.updatedAt),
      workItemDigest: workItemDigest(workItem),
      pinned: PINNED,
      mode: 'headless',
      createdBy: null,
    });
  });

  afterEach(() => {
    resetIntakeStore();
    resetIntakeCheckouts();
    resetWorkItemReader();
    resetWorkItemChangeRequests();
    resetChangeRequestGateway();
    resetFunctionalAreaStore();
    resetIntakePrompts();
  });

  // contract.ts:128-133. Phase 4 (4.1) revisits this list for areas at any depth.
  // Step 2.2 changed it: a map with nothing in it is a map, `[]` (only `unmapped` passes), no
  // longer "no check" — only a repository with no map at all skips the check.
  it('the gate context: the known ids per repository; no check only with no map at all', async () => {
    const ctx = await crIntakeContract.buildGateContext({
      owner: intakeOwner(intake),
      workspace: { cwd: root, readOnlyDirs: [] },
      mergeDraft: () => Promise.resolve(),
      readDraft: () => Promise.resolve(null),
      priorOutputs: {},
      stepParameters: {},
    });
    expect([...ctx.base.knownAreaIds]).toEqual([
      [LEDGERLY, KNOWN],
      [LEDGERLY_ADMIN, []],
      [LEDGERLY_MOBILE, undefined],
    ]);
    // The CR engine's tri-state, which cr-intake now reads too: a map with nothing in it is
    // `[]`, where only `unmapped` passes; no map at all is no check.
    expect(knownAreaIds(await compileAreaIndex(dirOf(LEDGERLY_ADMIN)))).toEqual([]);
    expect(knownAreaIds(await compileAreaIndex(dirOf(LEDGERLY_MOBILE)))).toBeUndefined();
  });

  // run.ts (`areaListLines(index)`, brief.ts) rendered by prompt.ts. Step 4.4 changed it on
  // purpose from one flat line per declared area, shallowest folder first: the hierarchy
  // indented, level 3 by name only, no folder for a folderless node, `features` per decision 1.12.
  it("the analyst's list: the hierarchy indented, level 3 by name only", async () => {
    const run = await prepareIntakeRun(intake, 'headless', null, '2026-10-10');
    // The whole section, contiguous; the first message goes on after it.
    expect(run.prompt.first.replaceAll(root, '<root>')).toContain(
      [
        '## Its repositories',
        '',
        '### ledgerly',
        '',
        'Checked out read-only at `aaaaaaaaaaaa` in `<root>/ledgerly`.',
        "Its repository id, a change request's `repositoryId` when it lands here: `11111111-1111-4111-8111-111111111111`.",
        'The work item targets: `invoicing` (primary).',
        '',
        'Its functional areas (an indented one is part of the one above it):',
        // Each under its `parent`, two spaces a level, siblings in the compiler's order. This map
        // is the old format, so the top two levels keep their features: a nested child repeats
        // the features of the folder above it, which it inherits by directory. Step 2.2: every
        // folder naming a functional area is listed (`dirs`), so the joining web/invoices shows;
        // a folder that names none of its own (server/invoices/lines) is not one of them.
        '- `invoicing` — Invoices (server/invoices/, web/invoices/): Billing the customer. (features: Raise an invoice; Send a reminder)',
        '  - `invoice-pdf` — Invoice PDF (server/invoices/pdf/): Rendering an invoice. (features: Raise an invoice; Send a reminder)',
        '    - `invoice-fonts` — Invoice fonts',
        '- `dashboard` — Dashboard (web/dashboard/): What you are owed.',
        '',
        '### ledgerly-admin',
        '',
        'Checked out read-only at `bbbbbbbbbbbb` in `<root>/ledgerly-admin`.',
        "Its repository id, a change request's `repositoryId` when it lands here: `22222222-2222-4222-8222-222222222222`.",
        '',
        'It declares no code map: use `unmapped` for its functional areas.',
        '',
        '### ledgerly-mobile',
        '',
        'Checked out read-only at `cccccccccccc` in `<root>/ledgerly-mobile`.',
        "Its repository id, a change request's `repositoryId` when it lands here: `33333333-3333-4333-8333-333333333333`.",
        '',
        'It declares no code map: use `unmapped` for its functional areas.',
      ].join('\n'),
    );
  });

  // Step 2.4: the work item keeps the ids it was given. The analyst is told what its repository's
  // map made of them (a rename's new id, a split's every part, the first part primary), and the
  // gate context carries both, for the Epic's coverage rule.
  it('resolves the work item’s former target ids before the prompt and in the gate context', async () => {
    await writeRepository('ledgerly-renamed', [
      [
        '_rogo/functional-area-list.yaml',
        [
          'functionalAreas:',
          '  - { id: billing, name: Billing, purpose: In., formerly: [invoicing] }',
          '  - { id: charges, name: Charges, purpose: Taking., formerly: [money] }',
          '  - { id: refunds, name: Refunds, purpose: Giving back., formerly: [money] }',
          '',
        ].join('\n'),
      ],
      ['server/_rogo/policy.yaml', 'functionalAreas: [billing, charges, refunds]\n'],
    ]);
    const renamed = path.join(root, 'ledgerly-renamed');
    registerIntakeCheckouts({
      ...checkoutsOnDisk(),
      prepare: () =>
        Promise.resolve({
          root,
          dirs: [{ repositoryId: LEDGERLY, name: 'ledgerly-renamed', path: renamed }],
          files: [],
        }),
    });
    const targeting: WorkItemForIntake = {
      ...workItem,
      repositories: [{ id: LEDGERLY, name: 'ledgerly-renamed', defaultBranch: 'main' }],
      functionalAreas: [
        { repositoryId: LEDGERLY, functionalAreaId: 'invoicing' },
        { repositoryId: LEDGERLY, functionalAreaId: 'money' },
      ],
    };
    registerWorkItemReader({
      detail: () => Promise.resolve(null),
      get: () => Promise.resolve(structuredClone(targeting)),
      similar: () => Promise.resolve([]),
      list: () => Promise.resolve([]),
      workAround: () => Promise.resolve({ comesAfter: [], comesBefore: [], openInProjects: [] }),
    });
    const run = await prepareIntakeRun(intake, 'headless', null, '2026-10-10');
    expect(run.prompt.first).toContain(
      'The work item targets: `billing` (primary), `charges`, `refunds`.',
    );
    // The work item itself is not rewritten.
    expect(run.workItem.functionalAreas.map((a) => a.functionalAreaId)).toEqual([
      'invoicing',
      'money',
    ]);
    const ctx = await crIntakeContract.buildGateContext({
      owner: intakeOwner(intake),
      workspace: { cwd: root, readOnlyDirs: [] },
      mergeDraft: () => Promise.resolve(),
      readDraft: () => Promise.resolve(null),
      priorOutputs: {},
      stepParameters: {},
    });
    expect(ctx.base.targetedAreas).toEqual([
      { repositoryId: LEDGERLY, functionalAreaId: 'invoicing', became: ['billing'] },
      { repositoryId: LEDGERLY, functionalAreaId: 'money', became: ['charges', 'refunds'] },
    ]);
  });
});

// ── core/domain/cr-areas.ts — reading a classification ─────────────────────

function intake(named: unknown): Record<string, Record<string, unknown>> {
  return { request_intake: { payload: { areas: named } } };
}

describe('reading a classification (areasFromPriorOutputs)', () => {
  it('drops an entry whose role is neither primary nor touched; it is not demoted', () => {
    expect(
      areasFromPriorOutputs(
        intake([
          { area: 'invoicing', role: 'primary' },
          { area: 'dashboard', role: 'secondary' },
          { area: 'invoice-pdf' },
        ]),
      ),
    ).toEqual({ primary: 'invoicing', touched: [] });
  });

  // Phase 4 (4.2) reads the new scope here; a parent covering its descendants is 0.5's deliberate
  // change. Today the ids are read verbatim and no map is consulted.
  it('reads ids verbatim: a child does not bring its parent, a parent does not bring its children', () => {
    expect(
      areasFromPriorOutputs(
        intake([
          { area: 'invoice-fonts', role: 'primary' },
          { area: 'invoicing', role: 'touched' },
          { area: 'no-longer-declared', role: 'touched' },
        ]),
      ),
    ).toEqual({ primary: 'invoice-fonts', touched: ['invoicing', 'no-longer-declared'] });
  });

  it('reads `payload` when a record carries both it and `submitted`', () => {
    expect(
      areasFromPriorOutputs({
        request_intake: {
          payload: { areas: [{ area: 'invoicing', role: 'primary' }] },
          submitted: { areas: [{ area: 'dashboard', role: 'primary' }] },
        },
      }),
    ).toEqual({ primary: 'invoicing', touched: [] });
  });
});

// ── a correction reaches prior outputs ─────────────────────────────────────
//
// The route hands `applyAreaEdit`'s output patch to `ArtifactPersister.mergeOutputData`, a
// shallow merge (`output_data || patch`); `merged` does the same.

function merged(
  record: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return { ...record, ...patch };
}

describe('a correction reaches prior outputs', () => {
  const ANALYST = areas(['dashboard', 'primary']);
  const CORRECTION = areas(['invoice-pdf', 'primary'], ['invoicing', 'touched']);

  it('on the record the intake result writer leaves, it is what every later step reads', () => {
    const result = { ...nullRequestIntakePayload('minimal'), areas: ANALYST };
    const record = recordOf(result);
    expect(areasFromPriorOutputs({ request_intake: record })).toEqual({
      primary: 'dashboard',
      touched: [],
    });

    const patches = applyAreaEdit({
      current: record,
      // A CR from before 15 (the path `applyAreaEdit` keeps): its row carries the intake areas.
      // Intended change (15.3): `classificationOf` no longer puts them there — the list's
      // projection does, for a CR created after 15.
      metadata: { ...classificationOf(result, null).metadata, areas: result.areas },
      areas: CORRECTION,
      editedBy: 'jo',
      editedAt: '2026-10-10T00:00:00.000Z',
    });
    expect(Object.keys(patches.output).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'areas',
      'payload',
      'submitted',
    ]);
    const after = merged(record, patches.output);
    expect(areasFromPriorOutputs({ request_intake: after })).toEqual({
      primary: 'invoice-pdf',
      touched: ['invoicing'],
    });
    // Both payload keys and the hoisted list carry it; the rest of the payload is untouched.
    expect((after['payload'] as { areas: unknown }).areas).toEqual(CORRECTION);
    expect((after['submitted'] as { areas: unknown }).areas).toEqual(CORRECTION);
    expect(after['areas']).toEqual(CORRECTION);
    expect((after['payload'] as { requirements: unknown }).requirements).toEqual(
      result.requirements,
    );
    expect(patches.metadata['areasFromAnalyst']).toEqual(ANALYST);
  });

  it("an approved proposal's areas reach the record verbatim, and are read with one primary", () => {
    const workItem = workItemOf('request');
    const named = stated(
      ['invoicing', 'primary'],
      ['dashboard', 'primary'],
      ['invoice-pdf', 'touched'],
    );
    const proposal = edited(nullProposal('one_cr', workItem), (p) => {
      crOf(p, 'C1').areas = named;
    });
    const ctx = gateContext(workItem, { knownAreaIds: new Map([[LEDGERLY, KNOWN]]) });
    expect(gateFor('request')(proposal, ctx)).toEqual([]);

    const result = toIntakeResult({
      proposal,
      key: 'C1',
      workItem,
      intake: { number: 1, workItemRef: workItem.displayNumber },
    });
    expect(result.areas).toEqual(named);
    expect(areasFromPriorOutputs({ request_intake: recordOf(result) })).toEqual({
      primary: 'invoicing',
      touched: ['dashboard', 'invoice-pdf'],
    });
  });
});

// ── features/change-requests/cr-areas.routes.ts ────────────────────────────
//
// What integration/cr-areas.int.spec.ts leaves out. Phase 4 (4.1) changes this route to accept
// functional areas at any depth.

describe('PATCH /api/change-requests/:id/areas', () => {
  const auth = { 'x-test-user': 'tester' };
  let harness: TestHarness;

  function seedMap(files: [string, string][]): void {
    harness.store.branchFiles.set(`${TEST_IDS.repositoryId}:develop`, new Map(files));
  }

  async function crWithIntake(): Promise<string> {
    const draft = await getChangeRequestService().create(
      { repositoryId: TEST_IDS.repositoryId, title: 'Record payments', requirements: 'Pay.' },
      'tester',
    );
    const at = new Date('2026-10-10T00:00:00.000Z');
    harness.store.activityRecords.set('rec-intake', {
      id: 'rec-intake',
      changeRequestId: draft.id,
      phaseId: null,
      activityType: 'request_intake',
      agentId: null,
      status: 'completed',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData: { submitted: { areas: areas(['dashboard', 'primary']) } },
      errorMessage: null,
      correlationId: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    return draft.id;
  }

  function patch(crId: string, body: Areas): request.Test {
    return request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: body });
  }

  beforeEach(() => {
    harness = buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('accepts two primaries, and a parent with its child and grandchild', async () => {
    seedMap(POLICIES);
    const crId = await crWithIntake();
    const twoPrimaries = areas(['invoicing', 'primary'], ['dashboard', 'primary']);
    expect((await patch(crId, twoPrimaries)).status).toBe(200);
    const atEveryDepth = areas(
      ['invoice-fonts', 'primary'],
      ['invoice-pdf', 'touched'],
      ['invoicing', 'touched'],
    );
    const res = await patch(crId, atEveryDepth);
    expect(res.status).toBe(200);
    expect(res.body.data.metadata.areas).toEqual(atEveryDepth);
  });

  it('refuses an unknown id with the message naming it and the declared list in the details', async () => {
    seedMap(POLICIES);
    const crId = await crWithIntake();
    const res = await patch(
      crId,
      areas(['invoicing', 'primary'], ['invoicing/invoice-pdf', 'touched']),
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'AREAS_UNKNOWN',
      message: 'unknown functional area id(s): invoicing/invoice-pdf',
      details: { known: KNOWN },
    });
  });

  it('refuses a correction with no primary, in functional area words', async () => {
    seedMap(POLICIES);
    const crId = await crWithIntake();
    const res = await patch(crId, areas(['invoicing', 'touched']));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'AREAS_NO_PRIMARY',
      message: 'at least one functional area must be marked primary',
      remediation: "mark the functional area the change is really about 'primary'",
    });
  });

  // The functional area store keeps the map it read, so each of these is its own app.
  // Step 2.2 changed this one: a map with nothing in it is a map, so an id it does not declare
  // is refused and only `unmapped` passes (it was "checks no id when the map declares none").
  it('a map with nothing in it knows no id: only unmapped passes', async () => {
    seedMap(NO_AREAS);
    const crId = await crWithIntake();
    const refused = await patch(crId, areas(['anything-at-all', 'primary']));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({ code: 'AREAS_UNKNOWN', details: { known: [] } });
    expect((await patch(crId, areas(['unmapped', 'primary']))).status).toBe(200);
  });

  // Step 2.4: an id the central list keeps in `formerly` is still known (it resolves on read).
  it('a former id passes as known', async () => {
    seedMap([
      [
        '_rogo/functional-area-list.yaml',
        'functionalAreas:\n  - { id: billing, name: Billing, purpose: In., formerly: [invoicing] }\n',
      ],
      ['server/_rogo/policy.yaml', 'functionalAreas: [billing]\n'],
    ]);
    const crId = await crWithIntake();
    expect((await patch(crId, areas(['invoicing', 'primary']))).status).toBe(200);
    expect((await patch(crId, areas(['billing', 'primary']))).status).toBe(200);
  });

  // Step 2.2: a central list that does not parse is a map, never the permissive no-map state.
  it('a broken central list knows no id: only unmapped passes', async () => {
    seedMap([['_rogo/functional-area-list.yaml', 'functionalAreas: [\n']]);
    const crId = await crWithIntake();
    expect((await patch(crId, areas(['anything-at-all', 'primary']))).status).toBe(400);
    expect((await patch(crId, areas(['unmapped', 'primary']))).status).toBe(200);
  });

  it('checks no id when the repository has no map: no policy file at all', async () => {
    seedMap([['README.md', '# ledgerly\n']]);
    const crId = await crWithIntake();
    expect((await patch(crId, areas(['anything-at-all', 'primary']))).status).toBe(200);
  });
});

// ── packages/api-schemas — the shape of a classification ───────────────────

function entry(over: Record<string, unknown>): Record<string, unknown> {
  return { area: 'invoicing', role: 'primary', reason: 'where the behaviour lives', ...over };
}

function touchedEntries(n: number): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, k) => entry({ area: `area-${String(k)}`, role: 'touched' }));
}

describe('the classification schemas', () => {
  // Phase 4 (4.1, decision 1.3) decides whether the two roles stay.
  it('has two roles, primary and touched', () => {
    expect(assessmentAreaSchema.shape.role.options).toEqual(['primary', 'touched']);
    expect(assessmentAreaSchema.safeParse(entry({ role: 'secondary' })).success).toBe(false);
  });

  // The schema bounds only the id's length; a path through the tree parses, and the gate is
  // what refuses an id the map does not declare.
  it('takes any id of 1 to 64 characters', () => {
    expect(assessmentAreaSchema.safeParse(entry({ area: 'invoicing/invoice-pdf' })).success).toBe(
      true,
    );
    expect(assessmentAreaSchema.safeParse(entry({ area: 'x'.repeat(64) })).success).toBe(true);
    expect(assessmentAreaSchema.safeParse(entry({ area: 'x'.repeat(65) })).success).toBe(false);
    expect(assessmentAreaSchema.safeParse(entry({ area: '' })).success).toBe(false);
  });

  // Decision 4: the model is told about roles in functional area words, never a bare "area".
  it('describes the roles to the model in functional area words', () => {
    const role = assessmentAreaSchema.shape.role.description ?? '';
    expect(role).toContain('primary: the functional area this change is ABOUT');
    expect(role).toContain('At least one functional area is primary');
    expect(role).toContain('touched: the change reaches into it but the functional area is not');
    expect(role).not.toMatch(/\b(?<!functional )area\b/);
  });

  it('needs at least one area in an assessment and a proposed change request; a correction takes 1 to 16', () => {
    const payload = nullRequestIntakePayload('minimal');
    expect(submitAssessmentSchema.safeParse({ ...payload, areas: [] }).success).toBe(false);

    const cr = crOf(nullProposal('one_cr', workItemOf('request')), 'C1');
    expect(proposedChangeRequestSchema.safeParse(cr).success).toBe(true);
    expect(proposedChangeRequestSchema.safeParse({ ...cr, areas: [] }).success).toBe(false);

    // The body asks for no primary; the route does (AREAS_NO_PRIMARY).
    expect(updateCrAreasBodySchema.safeParse({ areas: [] }).success).toBe(false);
    expect(updateCrAreasBodySchema.safeParse({ areas: touchedEntries(16) }).success).toBe(true);
    expect(updateCrAreasBodySchema.safeParse({ areas: touchedEntries(17) }).success).toBe(false);
  });
});
