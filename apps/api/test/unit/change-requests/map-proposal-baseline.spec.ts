// Baseline of an approved map proposal, end to end
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 0, step 0.4):
// submit → design gate → approval → map files written → the real compiler
// reads them back. Phase 2 (2.7) writes the central list when the repository
// has one; the first block pins the older format, which 2.7 keeps exactly (a
// repository with no list keeps its definitions in its folders and never gets
// a list), and the second the central list.
//
// `promote-map.spec.ts` recompiles one rendered addition from a Map; the
// approval trigger is covered over the HTTP surface by
// `design-review.int.spec.ts`, which never recompiles what it wrote. Here the
// whole path runs on a worktree on disk: the trigger compiles it, the
// artifacts are written into it, and the compiler reads it again.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from a mkdtemp root */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { mapProposalSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { AgentArtifact } from '../../../src/agent-execution/core/domain/agent.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { designGateReason } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import {
  type SubmitDesignInput,
  submitDesignSchema,
} from '../../../src/change-requests/core/activities/solution-design/schema.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { coverageOf } from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import {
  declaredAreas,
  resolveLabels,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';
import { promoteMapOnApproval } from '../../../src/governance/core/code-map-driven-governance/on-approval.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';

const CR_ID = 'cr-map-proposal';

// The map before the change request: a root with no area, `engine`, and `web`
// spanning two folders — `apps/web` defines it, `packages/web-kit` joins it.
const WEB_POLICY = `# Hand-written by the operator.
functionalArea: web
name: Web
purpose: The web app.
contractSurface: true # consumed by the CLI too
`;
const BEFORE: Record<string, string> = {
  '_rogo/policy.yaml': 'crossCutting: false\n',
  'apps/api/_rogo/policy.yaml': 'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
  'apps/web/_rogo/policy.yaml': WEB_POLICY,
  'packages/web-kit/_rogo/policy.yaml': 'functionalArea: web\n',
};

// Two new levels under `engine` (billing, and payments inside it) and an
// amendment that moves `web` under `engine` and raises its floor.
type ProposalInput = z.input<typeof mapProposalSchema>;
type AddInput = Extract<ProposalInput, { kind: 'add' }>;

const BILLING_ADD: AddInput = {
  kind: 'add',
  dir: 'apps/api/src/billing',
  functionalArea: 'billing',
  name: 'Billing',
  purpose: 'Invoices customers.',
  features: ['Send an invoice'],
  parent: 'engine',
  reason: 'Engine is the pipeline; invoicing is a capability of its own.',
};
const PAYMENTS_ADD: AddInput = {
  kind: 'add',
  dir: 'apps/api/src/billing/payments',
  functionalArea: 'payments',
  name: 'Payments',
  purpose: 'Takes money.',
  parent: 'billing',
  rigor: 'full',
  reason: 'Taking money is its own concern inside billing.',
};
const WEB_AMEND: ProposalInput = {
  kind: 'amend',
  functionalArea: 'web',
  changes: { purpose: 'The web app and its review surface.', parent: 'engine', rigor: 'full' },
  reason: 'The web app is now served by the engine.',
};
const PROPOSALS: ProposalInput[] = [BILLING_ADD, PAYMENTS_ADD, WEB_AMEND];

let worktree: string;

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, relPath)), { recursive: true });
    await writeFile(path.join(root, relPath), content);
  }
}

async function writeArtifacts(root: string, artifacts: readonly AgentArtifact[]): Promise<void> {
  await writeFiles(
    root,
    Object.fromEntries(artifacts.map((artifact) => [artifact.relativePath, artifact.content])),
  );
}

// The gate context a minimal-depth design runs under, as the canned payload's
// own spec builds it (`solution-design.spec.ts`, "null payloads"), with the
// map compiled off the worktree.
async function gateContext(): Promise<DesignGateContext> {
  return {
    triage: {
      depth: 'minimal',
      mustCover: [{ id: 'C1', point: 'The exact wording of the summary line' }],
      requiredAnalyses: [],
    },
    requirementIds: ['R1'],
    draft: { decisions: () => [], contradictionFlags: () => [] },
    listing: null,
    knownDecisionMemoryIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: await compileAreaIndex(worktree),
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
  };
}

// The canned minimal design, its one component placed in the proposed areas.
function design(proposals: unknown[], areas: string[]): SubmitDesignInput {
  const canned = nullDesignPayload('minimal', ['R1']);
  const [component] = canned.components;
  if (component === undefined) throw new Error('canned design has no component');
  return submitDesignSchema.parse({
    ...canned,
    components: [{ ...component, areas }],
    mapProposal: proposals,
  });
}

function approve(outputData: Record<string, unknown>) {
  return promoteMapOnApproval({
    changeRequestId: CR_ID,
    crNumber: 7,
    worktreePath: worktree,
    activityType: 'design_review_l1',
    activityRole: 'reviewer',
    outputData,
    date: '2026-10-10',
  });
}

const APPROVED = { shape: 'structured', decision: 'approved', comments: '' };

let reader: FakePriorOutputReader;

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'map-proposal-baseline-'));
  await writeFiles(worktree, BEFORE);
  reader = new FakePriorOutputReader();
  registerPriorOutputReader(reader);
});

afterEach(async () => {
  resetPriorOutputReader();
  await rm(worktree, { recursive: true, force: true });
});

describe('an approved map proposal, submit to recompile — baseline', () => {
  it('passes the gate, is written on approval, and compiles back as proposed', async () => {
    // Submit: the payload parses and the gate, judging against the real
    // compiled map, accepts it.
    const payload = design(PROPOSALS, ['billing', 'payments']);
    expect(designGateReason(payload, await gateContext())).toBeNull();

    // Approval: the trigger reads the design the architect persisted and
    // renders the files from it.
    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    const outcome = await approve(APPROVED);
    expect(outcome.ran).toBe(true);
    expect(outcome.addedIds).toEqual(['billing', 'payments']);
    expect(outcome.amendedIds).toEqual(['web']);
    expect(outcome.warnings).toEqual([]);
    // Kept in Phase 2 (2.7): with no central list, each proposal is still
    // written into its folder's policy — the central round trip is below.
    expect(outcome.artifacts.map((artifact) => artifact.relativePath)).toEqual([
      'apps/api/src/billing/_rogo/policy.yaml',
      'apps/api/src/billing/payments/_rogo/policy.yaml',
      'apps/web/_rogo/policy.yaml',
    ]);
    expect(new Set(outcome.artifacts.map((artifact) => artifact.artifactType))).toEqual(
      new Set(['code_map_policy']),
    );

    // Recompile: the real compiler reads the written files back.
    await writeArtifacts(worktree, outcome.artifacts);
    const index = await compileAreaIndex(worktree);
    expect(index.warnings).toEqual([]);
    expect(index.errors).toEqual([]);
    expect(
      declaredAreas(index).map(({ area, name, purpose, parent, depth, rigor, dir }) => ({
        area,
        name,
        purpose,
        parent,
        depth,
        rigor,
        dir,
      })),
    ).toEqual([
      {
        area: 'engine',
        name: 'Engine',
        purpose: 'The engine.',
        parent: null,
        depth: 0,
        rigor: null,
        dir: 'apps/api',
      },
      {
        area: 'web',
        name: 'Web',
        purpose: 'The web app and its review surface.',
        parent: 'engine',
        depth: 1,
        rigor: 'full',
        dir: 'apps/web',
      },
      {
        area: 'billing',
        name: 'Billing',
        purpose: 'Invoices customers.',
        parent: 'engine',
        depth: 1,
        rigor: null,
        dir: 'apps/api/src/billing',
      },
      {
        area: 'payments',
        name: 'Payments',
        purpose: 'Takes money.',
        parent: 'billing',
        depth: 2,
        rigor: 'full',
        dir: 'apps/api/src/billing/payments',
      },
    ]);

    // Each file is claimed by the deepest folder that names an area.
    expect(resolveLabels(index, 'apps/api/src/run.ts').area).toBe('engine');
    expect(resolveLabels(index, 'apps/api/src/billing/invoice.ts').area).toBe('billing');
    expect(resolveLabels(index, 'apps/api/src/billing/payments/charge.ts').area).toBe('payments');
    // The joining folder follows the amended definition: same id, new place in the tree.
    const webKit = index.areas.find((entry) => entry.dir === 'packages/web-kit');
    expect(webKit).toMatchObject({ area: 'web', parent: 'engine', depth: 1 });
  });

  it('an amendment patches only the defining file, keeping what it did not mention', async () => {
    const payload = design(PROPOSALS, ['billing', 'payments']);
    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    await writeArtifacts(worktree, (await approve(APPROVED)).artifacts);

    // Kept in Phase 2 (2.7) for the older format; with a central list the
    // amendment patches the list's entry (below).
    const web = await readFile(path.join(worktree, 'apps/web/_rogo/policy.yaml'), 'utf8');
    expect(web).toContain('# Hand-written by the operator.');
    expect(web).toContain('contractSurface: true # consumed by the CLI too');
    expect(web).toContain('parent: engine');
    // The joining folder's file is not touched.
    expect(await readFile(path.join(worktree, 'packages/web-kit/_rogo/policy.yaml'), 'utf8')).toBe(
      'functionalArea: web\n',
    );
    // An added area's definition is written into its folder's file. Kept in
    // Phase 2 (2.7) for the older format, which never gets a list.
    await expect(
      readFile(path.join(worktree, '_rogo/functional-area-list.yaml'), 'utf8'),
    ).rejects.toThrow();
    const billing = await readFile(
      path.join(worktree, 'apps/api/src/billing/_rogo/policy.yaml'),
      'utf8',
    );
    expect(billing).toContain('# Functional area proposed by CR-7 and accepted at design review.');
    expect(billing).toContain('functionalArea: billing');
    expect(billing).toContain('name: Billing');
    expect(billing).toContain('parent: engine');
  });

  it('after the recompile, the gate refuses the same areas proposed again', async () => {
    const payload = design(PROPOSALS, ['billing', 'payments']);
    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    await writeArtifacts(worktree, (await approve(APPROVED)).artifacts);
    const ctx = await gateContext();

    // The id is declared now.
    const again = design([BILLING_ADD], ['billing']);
    expect(designGateReason(again, ctx)).toContain('which the map already declares');
    // A new id in a folder that now carries a policy file is an amendment, not an addition.
    // Kept in Phase 2 (2.7) for the older format, where any policy file there
    // defines that folder; with a central list only a policy naming an id does.
    const sameFolder = design(
      [{ ...BILLING_ADD, functionalArea: 'invoicing', name: 'Invoicing' }],
      ['invoicing'],
    );
    expect(designGateReason(sameFolder, ctx)).toContain('already carry a policy file');
    // The new areas are placements now, with no proposal.
    expect(designGateReason(design([], ['payments']), ctx)).toBeNull();
  });

  it('nothing is written without an approval', async () => {
    const payload = design(PROPOSALS, ['billing', 'payments']);
    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    const outcome = await approve({ shape: 'structured', decision: 'rejected', comments: 'No.' });
    expect(outcome).toEqual({
      ran: false,
      artifacts: [],
      addedIds: [],
      amendedIds: [],
      warnings: [],
    });
  });
});

describe('the map proposal schema — baseline', () => {
  it('an addition may leave out its folder', () => {
    const folderless = Object.fromEntries(
      Object.entries(BILLING_ADD).filter(([key]) => key !== 'dir'),
    );
    // Changed in Phase 2 (2.7): `dir` is optional, so a folderless functional
    // area can be proposed; the gate refuses one in the older format.
    expect(mapProposalSchema.safeParse(folderless).success).toBe(true);
    expect(mapProposalSchema.safeParse(BILLING_ADD).success).toBe(true);
  });

  it('an addition carries the definition and the folder labels in one object', () => {
    const parsed = mapProposalSchema.parse(PAYMENTS_ADD);
    // Kept flat in Phase 2 on purpose (2.7): the definition and folder fields
    // are separate shapes spread into one object, so stored designs parse
    // unchanged and `review-lenses.ts` (workflow code) reads labels where it
    // always has; `promote-map.ts` routes each half to its file.
    expect(parsed).toEqual({
      kind: 'add',
      dir: 'apps/api/src/billing/payments',
      functionalArea: 'payments',
      name: 'Payments',
      purpose: 'Takes money.',
      features: [],
      parent: 'billing',
      crossCutting: false,
      rigor: 'full',
      reason: 'Taking money is its own concern inside billing.',
    });
  });
});

// ── with a central list (2.7) ──────────────────────────────────────────────

// The same repository on the central list: `shared` at the root, `engine` on
// `apps/api`, `web` on two folders. The list is hand-written — a comment, a
// purpose folded by hand — and must come back that way.
const CENTRAL_LIST = `# Functional areas, hand-written.
functionalAreas:
  - id: shared
    name: Shared code
    purpose: >-
      What every functional area uses: ports, wire schemas and the repository root. Changes there
      are reported, never held.
    crossCutting: true
  - id: engine
    name: Engine
    purpose: The engine.
  - id: web
    name: Web
    purpose: The web app.
`;
const CENTRAL_WEB_POLICY = `# Hand-written by the operator.
functionalAreas: [web]
contractSurface: true # consumed by the CLI too
`;
const CENTRAL_BEFORE: Record<string, string> = {
  '_rogo/functional-area-list.yaml': CENTRAL_LIST,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
  'apps/api/_rogo/policy.yaml': 'functionalAreas: [engine]\n',
  'apps/web/_rogo/policy.yaml': CENTRAL_WEB_POLICY,
  'packages/web-kit/_rogo/policy.yaml': 'functionalAreas: [web]\n',
};

// `billing` on its own folder under `engine`; `payments` a folderless level 3
// under it; an amendment moving `web` under `engine` (the list's half) and
// raising the floor on `apps/web` (the folder's half).
const CENTRAL_BILLING_ADD: AddInput = {
  kind: 'add',
  dir: 'apps/api/src/billing',
  functionalArea: 'billing',
  name: 'Billing',
  purpose: 'Invoices customers.',
  parent: 'engine',
  sensitivity: 'human-required',
  reason: 'Engine is the pipeline; invoicing is a capability of its own.',
};
const CENTRAL_PAYMENTS_ADD: AddInput = {
  kind: 'add',
  functionalArea: 'payments',
  name: 'Payments',
  purpose: 'Takes money.',
  parent: 'billing',
  reason: 'Taking money is its own concern inside billing; it lives in the billing folder for now.',
};
const CENTRAL_WEB_AMEND: ProposalInput = {
  kind: 'amend',
  functionalArea: 'web',
  dir: 'apps/web',
  changes: { purpose: 'The web app and its review surface.', parent: 'engine', rigor: 'full' },
  reason: 'The web app is now served by the engine.',
};
const CENTRAL_PROPOSALS: ProposalInput[] = [
  CENTRAL_BILLING_ADD,
  CENTRAL_PAYMENTS_ADD,
  CENTRAL_WEB_AMEND,
];

describe('an approved map proposal with a central list, submit to recompile', () => {
  beforeEach(async () => {
    await writeFiles(worktree, CENTRAL_BEFORE);
  });

  it('passes the gate, merges into the list and points the folders, and compiles back', async () => {
    const payload = design(CENTRAL_PROPOSALS, ['billing', 'payments']);
    expect(designGateReason(payload, await gateContext())).toBeNull();

    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    const outcome = await approve(APPROVED);
    expect(outcome.ran).toBe(true);
    expect(outcome.addedIds).toEqual(['billing', 'payments']);
    expect(outcome.amendedIds).toEqual(['web']);
    expect(outcome.warnings).toEqual([]);
    // Three proposals, ONE list; a folder only where a proposal names one.
    expect(
      outcome.artifacts.map((artifact) => [artifact.relativePath, artifact.artifactType]),
    ).toEqual([
      ['_rogo/functional-area-list.yaml', 'code_map_list'],
      ['apps/api/src/billing/_rogo/policy.yaml', 'code_map_policy'],
      ['apps/web/_rogo/policy.yaml', 'code_map_policy'],
    ]);

    await writeArtifacts(worktree, outcome.artifacts);
    const index = await compileAreaIndex(worktree);
    expect(index.format).toBe('central');
    expect(index.warnings).toEqual([]);
    expect(index.errors).toEqual([]);
    expect(index.hierarchyErrors).toEqual([]);
    expect(
      index.definitions.map(({ id, name, purpose, parent, depth, dirs }) => ({
        id,
        name,
        purpose,
        parent,
        depth,
        dirs,
      })),
    ).toEqual([
      {
        id: 'shared',
        name: 'Shared code',
        purpose:
          'What every functional area uses: ports, wire schemas and the repository root. Changes there are reported, never held.',
        parent: null,
        depth: 0,
        dirs: [''],
      },
      {
        id: 'engine',
        name: 'Engine',
        purpose: 'The engine.',
        parent: null,
        depth: 0,
        dirs: ['apps/api'],
      },
      {
        id: 'billing',
        name: 'Billing',
        purpose: 'Invoices customers.',
        parent: 'engine',
        depth: 1,
        dirs: ['apps/api/src/billing'],
      },
      {
        id: 'payments',
        name: 'Payments',
        purpose: 'Takes money.',
        parent: 'billing',
        depth: 2,
        dirs: [],
      },
      {
        id: 'web',
        name: 'Web',
        purpose: 'The web app and its review surface.',
        parent: 'engine',
        depth: 1,
        dirs: ['apps/web', 'packages/web-kit'],
      },
    ]);

    // The new folder points at `billing` and carries its label; the
    // folderless `payments` reads billing's files.
    expect(resolveLabels(index, 'apps/api/src/billing/invoice.ts')).toMatchObject({
      areas: ['billing'],
      sensitivity: 'human-required',
      unclaimed: false,
    });
    expect(resolveLabels(index, 'apps/api/src/run.ts').areas).toEqual(['engine']);
    expect(coverageOf(index, 'payments')).toEqual(['apps/api/src/billing']);
    expect(resolveLabels(index, 'apps/web/page.tsx')).toMatchObject({
      areas: ['web'],
      rigor: 'full',
    });
    expect(resolveLabels(index, 'packages/web-kit/button.tsx').rigor).toBeNull();
  });

  it('keeps every unrelated entry, comment and folder as it was', async () => {
    const payload = design(CENTRAL_PROPOSALS, ['billing', 'payments']);
    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    await writeArtifacts(worktree, (await approve(APPROVED)).artifacts);

    const list = await readFile(path.join(worktree, '_rogo/functional-area-list.yaml'), 'utf8');
    expect(list).toBe(`# Functional areas, hand-written.
functionalAreas:
  - id: shared
    name: Shared code
    purpose: >-
      What every functional area uses: ports, wire schemas and the repository root. Changes there
      are reported, never held.
    crossCutting: true
  - id: engine
    name: Engine
    purpose: The engine.
  - id: billing
    name: Billing
    purpose: Invoices customers.
    parent: engine
  - id: payments
    name: Payments
    purpose: Takes money.
    parent: billing
  - id: web
    name: Web
    purpose: The web app and its review surface.
    parent: engine
`);
    // A pointer-only policy: no definition in a folder.
    const billing = await readFile(
      path.join(worktree, 'apps/api/src/billing/_rogo/policy.yaml'),
      'utf8',
    );
    expect(billing).toBe(
      '# Map change proposed by CR-7 and accepted at design review.\nfunctionalAreas:\n  - billing\nsensitivity: human-required\n',
    );
    // The amended folder: its label set, its comments kept, its pointer as it was.
    expect(await readFile(path.join(worktree, 'apps/web/_rogo/policy.yaml'), 'utf8')).toBe(
      `${CENTRAL_WEB_POLICY}rigor: full\n`,
    );
    expect(await readFile(path.join(worktree, 'packages/web-kit/_rogo/policy.yaml'), 'utf8')).toBe(
      'functionalAreas: [web]\n',
    );
  });

  it('after the recompile, the gate refuses the same functional areas proposed again', async () => {
    const payload = design(CENTRAL_PROPOSALS, ['billing', 'payments']);
    reader.set(CR_ID, 'solution_architect', { shape: 'structured', payload });
    await writeArtifacts(worktree, (await approve(APPROVED)).artifacts);
    const ctx = await gateContext();

    expect(designGateReason(design([CENTRAL_PAYMENTS_ADD], ['payments']), ctx)).toContain(
      'which the map already declares',
    );
    // The folder now names `billing`: a new functional area there is refused,
    // with the folderless way out named.
    const sameFolder = design(
      [{ ...CENTRAL_BILLING_ADD, functionalArea: 'invoicing', name: 'Invoicing' }],
      ['invoicing'],
    );
    expect(designGateReason(sameFolder, ctx)).toContain('whose policy already names one');
    // The new functional areas are placements now, at any depth.
    expect(designGateReason(design([], ['payments']), ctx)).toBeNull();
  });
});
