// The code map's write half (architect-grooms-the-code-map Phase 4;
// functional-area-hierarchy 2.7): an approved proposal → the map files the
// compiler reads back as exactly what was proposed — in the older format a
// folder policy defining the area, with a central list the list's entry and
// a folder policy pointing at it. The round trip is the property that matters — a
// file the compiler skips with a warning is an area that silently never
// exists, which is the failure this renderer exists to make impossible.

import type { CompiledAreaIndex, MapProposal } from '@rogo/api-schemas';
import { mapProposalSchema, policyFileSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { AgentArtifact } from '../../../src/agent-execution/core/domain/agent.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  declaredAreas,
  resolveLabels,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';
import {
  amendPolicyFile,
  policyFilePath,
  promoteMapProposals,
  renderPolicyFile,
} from '../../../src/governance/core/code-map-driven-governance/promote-map.js';

const ADD = {
  kind: 'add' as const,
  dir: 'apps/api/src/billing/',
  functionalArea: 'billing',
  name: 'Billing',
  purpose: 'Invoices customers.',
  features: ['Send an invoice'],
  parent: 'engine',
  crossCutting: false,
  rigor: 'full' as const,
  reason: 'Engine is the pipeline; invoicing is a capability of its own.',
};

const EXISTING = `# Hand-written by the operator.
functionalArea: web
name: Web
purpose: The web app.
contractSurface: true # consumed by the CLI too
`;

function reader(files: Record<string, string>): (relPath: string) => Promise<string | null> {
  const byPath = new Map(Object.entries(files));
  return (relPath) => Promise.resolve(byPath.get(relPath) ?? null);
}

async function compile(files: Record<string, string>): Promise<CompiledAreaIndex> {
  return compileAreaIndexFromFiles(Object.keys(files), reader(files));
}

describe('policyFilePath', () => {
  it('puts the file in the folder it governs, and the root file at the root', () => {
    expect(policyFilePath('apps/api/src/billing')).toBe('apps/api/src/billing/_rogo/policy.yaml');
    expect(policyFilePath('./apps/api/')).toBe('apps/api/_rogo/policy.yaml');
    expect(policyFilePath('.')).toBe('_rogo/policy.yaml');
    expect(policyFilePath('')).toBe('_rogo/policy.yaml');
  });
});

describe('renderPolicyFile', () => {
  it('writes exactly the fields the proposal set, and the compiler reads the area back', async () => {
    const artifact = renderPolicyFile(ADD, 7);
    expect(artifact.relativePath).toBe('apps/api/src/billing/_rogo/policy.yaml');
    expect(artifact.artifactType).toBe('code_map_policy');
    expect(artifact.content).toContain('proposed by CR-7');
    // Defaults the schema fills in anyway are not written.
    expect(artifact.content).not.toContain('crossCutting');
    expect(policyFileSchema.parse(parseYaml(artifact.content))).toEqual({
      functionalArea: 'billing',
      name: 'Billing',
      purpose: 'Invoices customers.',
      features: ['Send an invoice'],
      parent: 'engine',
      crossCutting: false,
      rigor: 'full',
    });

    const index = await compile({
      'apps/api/_rogo/policy.yaml': 'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
      [artifact.relativePath]: artifact.content,
    });
    const billing = declaredAreas(index).find((area) => area.area === 'billing');
    expect(billing?.dir).toBe('apps/api/src/billing');
    expect(billing?.parent).toBe('engine');
    expect(billing?.rigor).toBe('full');
    expect(billing?.depth).toBe(1);
    expect(index.warnings).toEqual([]);
  });
});

describe('amendPolicyFile', () => {
  it('patches only the proposed fields and keeps everything else, comments included', () => {
    const artifact = amendPolicyFile('apps/web/_rogo/policy.yaml', EXISTING, {
      kind: 'amend',
      functionalArea: 'web',
      changes: { purpose: 'The web app and its review surface.', rigor: 'full' },
      reason: 'The purpose predates the review surface.',
    });
    expect(artifact.relativePath).toBe('apps/web/_rogo/policy.yaml');
    expect(artifact.content).toContain('# Hand-written by the operator.');
    expect(artifact.content).toContain('contractSurface: true # consumed by the CLI too');
    expect(artifact.content).toContain('purpose: The web app and its review surface.');
    expect(artifact.content).toContain('rigor: full');
    expect(policyFileSchema.parse(parseYaml(artifact.content))).toMatchObject({
      functionalArea: 'web',
      name: 'Web',
      contractSurface: true,
      rigor: 'full',
    });
  });

  it('patches into an empty file rather than failing on it', () => {
    const artifact = amendPolicyFile('apps/web/_rogo/policy.yaml', '', {
      kind: 'amend',
      functionalArea: 'web',
      changes: { purpose: 'x' },
      reason: 'y',
    });
    expect(parseYaml(artifact.content)).toEqual({ purpose: 'x' });
  });
});

describe('promoteMapProposals', () => {
  it('renders every addition and patches every amendment against its defining file', async () => {
    const files = {
      'apps/api/_rogo/policy.yaml': 'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
      'apps/web/_rogo/policy.yaml': EXISTING,
    };
    const result = await promoteMapProposals({
      crNumber: 7,
      proposals: [
        ADD,
        {
          kind: 'amend',
          functionalArea: 'web',
          changes: { features: ['Review a design'] },
          reason: 'It reviews designs now.',
        },
      ],
      index: await compile(files),
      readFile: reader(files),
    });
    expect(result.addedIds).toEqual(['billing']);
    expect(result.amendedIds).toEqual(['web']);
    expect(result.warnings).toEqual([]);
    expect(result.artifacts.map((artifact) => artifact.relativePath)).toEqual([
      'apps/api/src/billing/_rogo/policy.yaml',
      'apps/web/_rogo/policy.yaml',
    ]);
  });

  it('skips, and says so, an amendment to an area the map no longer declares', async () => {
    const result = await promoteMapProposals({
      crNumber: 7,
      proposals: [
        { kind: 'amend', functionalArea: 'gone', changes: { purpose: 'x' }, reason: 'y' },
      ],
      index: await compile({}),
      readFile: () => Promise.resolve(null),
    });
    expect(result.artifacts).toEqual([]);
    expect(result.warnings).toEqual([
      'amendment to "gone" skipped: the map no longer declares that area',
    ]);
  });
});

// ── the central list (functional-area-hierarchy 2.7) ──────────────────────

// A hand-written list: a comment, a purpose folded by hand past the library's
// own width, a flow-style `formerly`, and `hubs`. None of it may move when a
// proposal is merged in.
const LIST = `# The repository's functional areas. Edit by hand or through a design.
functionalAreas:
  - id: shared
    name: Shared code
    purpose: >-
      What every functional area uses: ports, wire schemas, design-system primitives and the
      repository root. Changes there are reported, never held.
    crossCutting: true
  - id: engine
    name: Engine
    purpose: Runs the pipeline.
  - id: running-steps
    name: Running steps
    purpose: Runs one step.
    parent: engine # the engine's main job
  # Web stays top level.
  - id: web
    name: Web
    purpose: The web app.
    formerly: [frontend]
hubs:
  - apps/api/src/wiring.ts
`;

const CENTRAL: Record<string, string> = {
  '_rogo/functional-area-list.yaml': LIST,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\n',
  'apps/api/_rogo/policy.yaml': 'functionalAreas: [engine]\nrigor: full\n',
  'apps/api/src/steps/_rogo/policy.yaml': 'functionalAreas: [running-steps]\n',
  'apps/api/src/billing/_rogo/policy.yaml': '# Billing is risky.\nrisk: high\n',
  'apps/web/_rogo/policy.yaml': 'functionalAreas: [web]\n',
  'packages/web-kit/_rogo/policy.yaml': 'functionalAreas: [web]\n',
};

async function promoteCentral(proposals: MapProposal[], files = CENTRAL) {
  return promoteMapProposals({
    crNumber: 9,
    proposals,
    index: await compile(files),
    readFile: reader(files),
  });
}

// The files after the promotion, compiled again.
async function recompile(artifacts: readonly AgentArtifact[], files = CENTRAL) {
  const after = {
    ...files,
    ...Object.fromEntries(artifacts.map((artifact) => [artifact.relativePath, artifact.content])),
  };
  return { files: after, index: await compile(after) };
}

const RETRY_ADD: MapProposal = mapProposalSchema.parse({
  kind: 'add',
  functionalArea: 'retrying-a-step',
  name: 'Retrying a step',
  purpose: 'Runs a failed step again.',
  parent: 'running-steps',
  reason: 'Retrying is a capability of its own inside running steps.',
});

describe('promoteMapProposals — a repository with a central list', () => {
  it('adds a folderless level-3 functional area to the list alone, after its parent', async () => {
    const result = await promoteCentral([RETRY_ADD]);
    expect(result.warnings).toEqual([]);
    expect(result.addedIds).toEqual(['retrying-a-step']);
    expect(
      result.artifacts.map((artifact) => [artifact.relativePath, artifact.artifactType]),
    ).toEqual([['_rogo/functional-area-list.yaml', 'code_map_list']]);
    // Spliced in after `running-steps`, before the comment that belongs to
    // `web`; every other line as it was.
    const content = result.artifacts[0]?.content ?? '';
    expect(content).toBe(
      LIST.replace(
        "    parent: engine # the engine's main job\n",
        `    parent: engine # the engine's main job
  - id: retrying-a-step
    name: Retrying a step
    purpose: Runs a failed step again.
    parent: running-steps
`,
      ),
    );

    const { index } = await recompile(result.artifacts);
    expect(index.errors).toEqual([]);
    const retry = index.definitions.find((definition) => definition.id === 'retrying-a-step');
    expect(retry).toMatchObject({ parent: 'running-steps', depth: 2, dirs: [] });
  });

  it('merges several proposals into one list and points the named folders at them', async () => {
    const result = await promoteCentral([
      mapProposalSchema.parse({
        kind: 'add',
        functionalArea: 'billing',
        name: 'Billing',
        purpose: 'Charges customers.',
        parent: 'engine',
        dir: 'apps/api/src/billing',
        sensitivity: 'human-required',
        reason: 'Charging is its own capability.',
      }),
      mapProposalSchema.parse({
        kind: 'add',
        functionalArea: 'invoices',
        name: 'Invoices',
        purpose: 'The invoice record.',
        parent: 'billing',
        dir: 'apps/api/src/invoices',
        rigor: 'full',
        reason: 'Invoices sit inside billing.',
      }),
      RETRY_ADD,
    ]);
    expect(result.warnings).toEqual([]);
    expect(result.addedIds).toEqual(['billing', 'invoices', 'retrying-a-step']);
    expect(result.artifacts.map((artifact) => artifact.relativePath)).toEqual([
      '_rogo/functional-area-list.yaml',
      'apps/api/src/billing/_rogo/policy.yaml',
      'apps/api/src/invoices/_rogo/policy.yaml',
    ]);
    const [, billing, invoices] = result.artifacts;
    // The labels-only policy keeps its comment and label, and gains the id.
    expect(billing?.content).toBe(
      '# Billing is risky.\nrisk: high\nfunctionalAreas:\n  - billing\nsensitivity: human-required\n',
    );
    // A new folder gets a policy that only points.
    expect(parseYaml(invoices?.content ?? '')).toEqual({
      functionalAreas: ['invoices'],
      rigor: 'full',
    });
    expect(invoices?.content).toContain('proposed by CR-9');

    const { index } = await recompile(result.artifacts);
    expect(index.errors).toEqual([]);
    // List order: each new entry right after its parent's subtree.
    expect(index.definitions.map((definition) => [definition.id, definition.depth])).toEqual([
      ['shared', 0],
      ['engine', 0],
      ['running-steps', 1],
      ['retrying-a-step', 2],
      ['billing', 1],
      ['invoices', 2],
      ['web', 0],
    ]);
    expect(resolveLabels(index, 'apps/api/src/billing/charge.ts')).toMatchObject({
      areas: ['billing'],
      sensitivity: 'human-required',
      risk: 'high',
    });
    expect(resolveLabels(index, 'apps/api/src/invoices/invoice.ts').areas).toEqual(['invoices']);
  });

  it('patches an amendment into the list, keeping every unrelated entry byte for byte', async () => {
    const result = await promoteCentral([
      mapProposalSchema.parse({
        kind: 'amend',
        functionalArea: 'web',
        changes: { purpose: 'The web app and its review surface.', parent: 'engine' },
        reason: 'The engine serves it now.',
      }),
    ]);
    expect(result.warnings).toEqual([]);
    expect(result.amendedIds).toEqual(['web']);
    expect(result.artifacts.map((artifact) => artifact.relativePath)).toEqual([
      '_rogo/functional-area-list.yaml',
    ]);
    expect(result.artifacts[0]?.content).toBe(
      LIST.replace(
        '    purpose: The web app.\n    formerly: [frontend]\n',
        '    purpose: The web app and its review surface.\n    formerly: [frontend]\n    parent: engine\n',
      ),
    );
    const { index } = await recompile(result.artifacts);
    expect(index.definitions.find((definition) => definition.id === 'web')).toMatchObject({
      parent: 'engine',
      depth: 1,
      formerly: ['frontend'],
      dirs: ['apps/web', 'packages/web-kit'],
    });
  });

  it('points a folder at an existing functional area, and sets labels on its only folder', async () => {
    const result = await promoteCentral([
      mapProposalSchema.parse({
        kind: 'amend',
        functionalArea: 'web',
        dir: 'apps/docs',
        changes: { maturity: 'greenfield' },
        reason: 'The docs site is part of the web app.',
      }),
      mapProposalSchema.parse({
        kind: 'amend',
        functionalArea: 'running-steps',
        changes: { risk: 'high' },
        reason: 'Steps fail in production.',
      }),
    ]);
    expect(result.warnings).toEqual([]);
    expect(result.amendedIds).toEqual(['web', 'running-steps']);
    // No definition changed: the list is not rewritten.
    expect(result.artifacts.map((artifact) => artifact.relativePath)).toEqual([
      'apps/docs/_rogo/policy.yaml',
      'apps/api/src/steps/_rogo/policy.yaml',
    ]);
    const { index } = await recompile(result.artifacts);
    expect(index.errors).toEqual([]);
    expect(resolveLabels(index, 'apps/docs/index.md')).toMatchObject({
      areas: ['web'],
      maturity: 'greenfield',
    });
    expect(resolveLabels(index, 'apps/api/src/steps/run.ts')).toMatchObject({
      areas: ['running-steps'],
      risk: 'high',
      rigor: 'full',
    });
  });

  it('adds the id to a folder policy that names another, rather than replacing it', async () => {
    const result = await promoteCentral([
      mapProposalSchema.parse({
        kind: 'amend',
        functionalArea: 'web',
        dir: 'apps/api/src/steps',
        reason: 'The step pages live beside the steps.',
      }),
    ]);
    expect(result.artifacts[0]?.content).toBe('functionalAreas:\n  - running-steps\n  - web\n');
  });

  it('says what it could not write: features, folderless labels, labels on several folders', async () => {
    const result = await promoteCentral([
      mapProposalSchema.parse({
        ...RETRY_ADD,
        features: ['Retry a step'],
        rigor: 'full',
      }),
      mapProposalSchema.parse({
        kind: 'amend',
        functionalArea: 'web',
        changes: { risk: 'low' },
        reason: 'Calmer now.',
      }),
    ]);
    expect(result.addedIds).toEqual(['retrying-a-step']);
    expect(result.amendedIds).toEqual([]);
    expect(result.warnings).toEqual([
      'features of "retrying-a-step" not written: the central list carries none — a capability of its own is a child functional area',
      'rigor of "retrying-a-step" not written: they belong to a folder\'s policy, and the proposal names no folder',
      'risk of "web" not written: it has 2 folders, and the amendment names none',
    ]);
  });

  it('skips, and says so, an amendment to a functional area the list no longer declares', async () => {
    const result = await promoteCentral([
      { kind: 'amend', functionalArea: 'gone', changes: { purpose: 'x' }, reason: 'y' },
    ]);
    expect(result.artifacts).toEqual([]);
    expect(result.warnings).toEqual([
      'amendment to "gone" skipped: the map no longer declares that functional area',
    ]);
  });

  it('writes nothing when the merged list would be invalid', async () => {
    const result = await promoteCentral([
      mapProposalSchema.parse({ ...RETRY_ADD, parent: 'nowhere', dir: 'apps/api/src/retry' }),
    ]);
    expect(result.artifacts).toEqual([]);
    expect(result.addedIds).toEqual([]);
    expect(result.warnings).toEqual([
      'nothing written: the merged _rogo/functional-area-list.yaml would be invalid — "retrying-a-step" names parent "nowhere", which the list does not define',
    ]);
  });

  it('skips everything when the list does not parse, and never overwrites it', async () => {
    const broken = { ...CENTRAL, '_rogo/functional-area-list.yaml': 'functionalAreas: [\n' };
    const result = await promoteCentral([RETRY_ADD], broken);
    expect(result.artifacts).toEqual([]);
    // The YAML error is kept in the warning (run-logging 16.2).
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /^addition of "retrying-a-step" skipped: _rogo\/functional-area-list\.yaml does not parse \(invalid YAML: [^\n]+\) — fix the list first$/,
      ),
    ]);
  });
});

describe('promoteMapProposals — the older format', () => {
  it('skips a folderless addition and never creates a central list', async () => {
    const files = {
      'apps/api/_rogo/policy.yaml': 'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
    };
    const result = await promoteMapProposals({
      crNumber: 7,
      proposals: [mapProposalSchema.parse({ ...RETRY_ADD, parent: 'engine' })],
      index: await compile(files),
      readFile: reader(files),
    });
    expect(result.artifacts).toEqual([]);
    expect(result.warnings).toEqual([
      'addition of "retrying-a-step" skipped: with no central list (_rogo/functional-area-list.yaml) a functional area is defined in its folder\'s policy, and the proposal names no folder',
    ]);
  });

  it('lands two amendments to one functional area in its one file', async () => {
    const files = { 'apps/web/_rogo/policy.yaml': EXISTING };
    const result = await promoteMapProposals({
      crNumber: 7,
      proposals: [
        { kind: 'amend', functionalArea: 'web', changes: { purpose: 'Web.' }, reason: 'a' },
        { kind: 'amend', functionalArea: 'web', changes: { rigor: 'full' }, reason: 'b' },
      ],
      index: await compile(files),
      readFile: reader(files),
    });
    expect(result.artifacts).toHaveLength(1);
    expect(parseYaml(result.artifacts[0]?.content ?? '')).toMatchObject({
      purpose: 'Web.',
      rigor: 'full',
      contractSurface: true,
    });
  });
});
