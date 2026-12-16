/* eslint-disable security/detect-non-literal-fs-filename -- temp folders this spec creates */
// The capability-level evidence step (in-session-doer-validation 1.1): at every submit, the files
// a doer's `holds` answers cite — and the producer answers a reviewer confirmed — are read from
// the run's worktree into the rules' `contents` — as the citation reader holds them
// (`SourceEntry`) — keyed by capability, never by activity type. Which files is the reader's
// `pathsToRead` over the files the payload writes and the worktree's typed listing taken at submit
// (one-citation-reader-and-shared-helpers 4.1). One file cap per submit, shared with the
// contract's own `prepareGate`, `must` answers first; what the cap cuts of the evidence is read
// after it, in batches of the cap (decision 6: past the cap is never "never readable"). A read
// that fails is an `unread` entry (not checked), never a denial. Which requests is
// `governance/evidence-reads.spec.ts`; the reader's containment is `prepare-gate.spec.ts`.

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  CompiledDocument,
  DocumentConformance,
  SubmitRejection,
  UpstreamConformance,
} from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { nullFileChangesPayload } from '../../../src/change-requests/core/activities/developer/null-payload.js';
import type { SubmitFileChangesInput } from '../../../src/change-requests/core/activities/developer/schema.js';
import type { SubmitGateContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  gateSubmit,
  judgedGateContext,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  createSubmitReader,
  MAX_CITED_FILES,
} from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type {
  DocumentConformanceGateContext,
  VerifiedDocumentConformance,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type { LedgerGateFields } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { ledgerContextOf } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../src/logger.js';
import type { SourceEntry } from '../../../src/shared/core/domain/citation/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

let root: string;
let outside: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-evidence-'));
  outside = await mkdtemp(path.join(tmpdir(), 'rogo-evidence-outside-'));
  await mkdir(path.join(root, 'src'));
  await mkdir(path.join(root, 'many'));
  await writeFile(path.join(root, 'src', 'must.ts'), 'export const must = 1;\n');
  await writeFile(path.join(root, 'src', 'explain.ts'), 'export const explain = 2;\n');
  await writeFile(path.join(outside, 'secret.ts'), 'secret\n');
  await symlink(path.join(outside, 'secret.ts'), path.join(root, 'src', 'escape.ts'));
  for (let index = 0; index < MAX_CITED_FILES + 10; index += 1) {
    await writeFile(
      path.join(root, 'many', `f${String(index)}.ts`),
      `export const f = ${String(index)};\n`,
    );
  }
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

// ── fixtures ─────────────────────────────────────────────────────────────────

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
    evidence: 'quote_line',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/checklists/sample.md',
    body: '## Items\n\n1. One.\n2. [explain] Two.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

const CHECK = doc({ id: 'check.change' });

function profile(...docs: CompiledDocument[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'p',
    warnings: [],
    rowsOwed: true,
    entries: docs.map((entry) => ({ ...entry, matchedBy: ['engine_test'] })),
  };
}

// A row answering check.change: #1 (must) citing `must`, #2 (explain) citing `explain`.
function answers(must: string, explain: string): DocumentConformance[] {
  return [
    {
      documentId: 'check.change',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: must },
        { n: 2, status: 'holds', locator: explain },
      ],
    },
  ];
}

// ── a small doer and a small reviewer, adapted as every contract is ──────────

const doerSchema = z.object({
  rows: z.array(z.unknown()),
  // Files the submission writes, with their rendered bytes.
  written: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
  // What the contract's own hook reads.
  symbols: z.array(z.string()).optional(),
});
type DoerPayload = z.infer<typeof doerSchema>;
type DoerCtx = LedgerGateFields & { hookRead?: (string | null)[] };

function doerCtx(documents: Partial<DocumentConformanceGateContext> = {}): DoerCtx {
  return {
    documents: {
      profile: profile(CHECK),
      pathExists: () => true,
      acceptedDecisionIds: [],
      ...documents,
    },
  };
}

function doer(
  over: Partial<SubmitGateContract<DoerPayload, DoerCtx>> = {},
): SubmitGateContract<DoerPayload, DoerCtx> {
  return {
    id: 'evidence_doer@1',
    submitTool: 'submit_evidence_doer',
    schema: doerSchema,
    gate: () => null,
    answersObligations: {
      answersOf: (payload) => payload.rows as DocumentConformance[],
      citablePaths: (payload) => payload.written ?? [],
      contextOf: ledgerContextOf,
    },
    ...over,
  };
}

// A `prepareGate` that reads its symbol files through the submit's reader, as the design's does.
const hookReading: NonNullable<SubmitGateContract<DoerPayload, DoerCtx>['prepareGate']> = async (
  payload,
  ctx,
  reader,
) => {
  const reads = reader === undefined ? [] : await reader.read(payload.symbols ?? []);
  return { ...ctx, hookRead: reads.map((read) => read.content) };
};

async function contentsOf(
  contract: SubmitGateContract<DoerPayload, DoerCtx>,
  payload: DoerPayload,
  ctx: DoerCtx = doerCtx(),
): Promise<ReadonlyMap<string, SourceEntry | string | null> | undefined> {
  return (await judgedGateContext(contract, payload, ctx, root)).documents?.contents;
}

// A file's bytes as the reader holds them.
const file = (content: string): SourceEntry => ({ kind: 'file', content });

// The text of a `contents` entry, when it is a file's; undefined otherwise.
function textOf(entry: SourceEntry | string | null | undefined): string | undefined {
  if (typeof entry === 'string') return entry;
  return entry?.kind === 'file' ? entry.content : undefined;
}

// ── the reader one submit shares ─────────────────────────────────────────────

describe('createSubmitReader — one budget per submit', () => {
  it('spends the cap across every read, reads a path once and charges it once', async () => {
    const reader = createSubmitReader(root, { maxFiles: 2 });
    expect((await reader.read(['src/must.ts'])).map((read) => read.content)).toEqual([
      'export const must = 1;\n',
    ]);
    const second = await reader.read(['./src/must.ts', 'src/explain.ts', 'many/f0.ts']);
    expect(second.map((read) => [read.path, read.notChecked ?? 'read'])).toEqual([
      ['src/must.ts', 'read'],
      ['src/explain.ts', 'read'],
      ['many/f0.ts', 'over_file_cap'],
    ]);
    expect([...reader.reads().keys()]).toEqual(['src/must.ts', 'src/explain.ts', 'many/f0.ts']);
  });
});

// ── the doer's side ──────────────────────────────────────────────────────────

describe('judgedGateContext — a doer’s cited evidence, read at submit', () => {
  it('reads every file a holds answer cites by line or quote', async () => {
    const contents = await contentsOf(doer(), {
      rows: answers('src/must.ts:1 — export const must = 1;', 'src/explain.ts:1'),
    });
    expect(Object.fromEntries(contents ?? [])).toEqual({
      'src/must.ts': file('export const must = 1;\n'),
      'src/explain.ts': file('export const explain = 2;\n'),
    });
    // The worktree's typed listing taken at this submit reaches the rules.
    const judged = await judgedGateContext(
      doer(),
      { rows: answers('src/must.ts:1', 'src/explain.ts:1') },
      doerCtx(),
      root,
    );
    expect(judged.documents?.listing?.entries.get('src/must.ts')).toBe('file');
    expect(judged.documents?.listing?.entries.get('many')).toBe('directory');
  });

  it('a bare path or a `#section` the listing has is not read; one it does not have, and a section’s file, are', async () => {
    const contents = await contentsOf(doer(), {
      rows: [
        {
          documentId: 'check.change',
          status: 'holds',
          items: [
            { n: 1, status: 'holds', locator: 'src/must.ts', locators: ['src/new.ts'] },
            { n: 2, status: 'holds', locator: 'src/explain.ts#Section' },
          ],
        },
      ],
    });
    expect(Object.fromEntries(contents ?? [])).toEqual({
      // Not in the listing: read, to tell (a file the run created would be there).
      'src/new.ts': { kind: 'unread', why: 'absent' },
      // A section is read off the file's bytes, on disk too (D2a).
      'src/explain.ts': file('export const explain = 2;\n'),
    });
  });

  it('a missing file is the doer’s miss; a symlink out is not checked; a path out of the repo is not read', async () => {
    const contents = await contentsOf(doer(), {
      rows: [
        {
          documentId: 'check.change',
          status: 'holds',
          items: [
            { n: 1, status: 'holds', locator: 'src/gone.ts:3' },
            { n: 2, status: 'holds', locator: '../outside.ts:1' },
          ],
        },
      ],
    });
    expect(Object.fromEntries(contents ?? [])).toEqual({
      'src/gone.ts': { kind: 'unread', why: 'absent' },
    });
    const linked = await contentsOf(doer(), {
      rows: answers('src/escape.ts:1 — secret', 'src/must.ts'),
    });
    expect(Object.fromEntries(linked ?? [])).toEqual({
      'src/escape.ts': { kind: 'unread', why: 'outside_worktree' },
    });
  });

  it('never reads a file the submission’s render supplies', async () => {
    const contents = await contentsOf(doer(), {
      rows: answers('_rogo/design.md:3 — the line', 'src/explain.ts:1'),
      written: [{ path: '_rogo/design.md', content: 'a\nb\nthe line\n' }],
    });
    expect([...(contents?.keys() ?? [])]).toEqual(['src/explain.ts']);
  });

  it('without a worktree root reads nothing: contents stay absent', async () => {
    const ctx = doerCtx();
    const judged = await judgedGateContext(
      doer(),
      { rows: answers('src/must.ts:1', 'src/explain.ts:1') },
      ctx,
    );
    expect(judged).toBe(ctx);
    expect(judged.documents?.contents).toBeUndefined();
  });

  it('never changes the run context: each submit gets its own reads', async () => {
    const ctx = doerCtx();
    await judgedGateContext(
      doer(),
      { rows: answers('src/must.ts:1', 'src/explain.ts:1') },
      ctx,
      root,
    );
    expect(ctx.documents?.contents).toBeUndefined();
  });

  it('a step that fails reads nothing, is logged, and the payload is still judged', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const throwing = doer({
      answersObligations: {
        answersOf: () => {
          throw new Error('render on fire');
        },
        contextOf: ledgerContextOf,
      },
    });
    const ctx = doerCtx();
    expect(await judgedGateContext(throwing, { rows: [] }, ctx, root)).toBe(ctx);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: 'evidence_doer@1',
        err: expect.objectContaining({ message: 'render on fire' }),
      }),
      'submit_gate.evidence_unread',
    );
    warn.mockRestore();
  });

  it('a contextOf that reads its context elsewhere is told nothing, and it is logged', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const elsewhere = doer({
      answersObligations: {
        answersOf: (payload) => payload.rows as DocumentConformance[],
        // A copy of the answers context: what it reads is not the gate context's field.
        contextOf: (ctx) => {
          const context = ledgerContextOf(ctx);
          return { ...context, answers: { ...context.answers } };
        },
      },
    });
    const contents = await contentsOf(elsewhere, { rows: answers('src/must.ts:1', 'src/must.ts') });
    expect(contents).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ contractId: 'evidence_doer@1', sides: ['answers'] }),
      'submit_gate.evidence_unreached',
    );
    warn.mockRestore();
  });
});

const many = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `many/f${String(from + index)}.ts`);

// check.change#1 is a `must`, #2 an `explain`; one row per cited file keeps them apart.
function citing(mustFiles: string[], explainFiles: string[]): DocumentConformance[] {
  return [
    ...mustFiles.map((file) => ({
      documentId: 'check.change',
      status: 'holds' as const,
      items: [
        { n: 1, status: 'holds' as const, locator: `${file}:1` },
        { n: 2, status: 'not_applicable' as const, reason: 'n/a' },
      ],
    })),
    ...explainFiles.map((file) => ({
      documentId: 'check.change',
      status: 'holds' as const,
      items: [
        { n: 1, status: 'holds' as const, locator: 'src/must.ts' },
        { n: 2, status: 'holds' as const, locator: `${file}:1` },
      ],
    })),
  ];
}

describe('judgedGateContext — the file cap is shared with the contract’s prepareGate', () => {
  it('reads the musts first, then the hook’s files, then the rest — past the cap, in batches of its own', async () => {
    // 10 `explain` files cited ahead of 30 `must` ones, and 15 for the hook: 55 > 50.
    const explains = many(0, 10);
    const musts = many(10, 30);
    const symbols = many(40, 15);
    const judged = await judgedGateContext(
      doer({ prepareGate: hookReading }),
      { rows: citing(musts, explains), symbols },
      doerCtx(),
      root,
    );
    const contents = judged.documents?.contents ?? new Map<string, SourceEntry | string | null>();
    // Every must was read, though cited after the explains.
    expect(musts.every((cited) => textOf(contents.get(cited)) !== undefined)).toBe(true);
    // The hook read through the same budget, after the musts: all 15 fit.
    expect(judged.hookRead?.every((content) => typeof content === 'string')).toBe(true);
    // 30 + 15 spent; 5 explains read through the submit's reader, the 5 its cap cut read after it.
    expect(explains.every((cited) => textOf(contents.get(cited)) !== undefined)).toBe(true);
    expect(contents.size).toBe(MAX_CITED_FILES + 5);
  });

  it('a hook that wants more than is left is cut too', async () => {
    const judged = await judgedGateContext(
      doer({ prepareGate: hookReading }),
      { rows: citing(many(0, 45), []), symbols: many(45, 10) },
      doerCtx(),
      root,
    );
    expect(judged.hookRead?.map((content) => content !== null)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

// ── the reviewer's side ──────────────────────────────────────────────────────

describe('judgedGateContext — the producer evidence a reviewer confirmed', () => {
  const reviewSchema = z.object({ rows: z.array(z.unknown()) });
  type ReviewPayload = z.infer<typeof reviewSchema>;

  const reviewer: SubmitGateContract<ReviewPayload, LedgerGateFields> = {
    id: 'evidence_review@1',
    submitTool: 'submit_evidence_review',
    schema: reviewSchema,
    gate: () => null,
    attestsObligations: {
      attestationsOf: (payload) => payload.rows as UpstreamConformance[],
      findingsOf: () => [],
      verdictOf: () => 'approve',
      verdictPolicy: { approving: ['approve'], sendBack: ['revise'] },
      contextOf: ledgerContextOf,
    },
  };

  const attestation: AttestationGateContext = {
    pathExists: () => true,
    producers: [
      {
        activityType: 'developer',
        ledger: obligationLedgerFor(profile(CHECK).entries),
        rows: [
          {
            documentId: 'check.change',
            status: 'holds',
            items: [
              { n: 1, status: 'holds', locator: 'src/must.ts:1 — export const must = 1;' },
              { n: 2, status: 'holds', locator: 'src/explain.ts:1' },
            ],
          },
        ],
      },
    ],
  };

  it('reads what the confirmed answers cite into attestation.contents', async () => {
    const judged = await judgedGateContext(
      reviewer,
      {
        rows: [
          {
            activityType: 'developer',
            documentId: 'check.change',
            obligationId: 'check.change#1',
            assessment: 'confirmed',
          },
          {
            activityType: 'developer',
            documentId: 'check.change',
            obligationId: 'check.change#2',
            assessment: 'disputed',
            reason: 'not there',
          },
        ],
      },
      { attestation },
      root,
    );
    expect(Object.fromEntries(judged.attestation?.contents ?? [])).toEqual({
      'src/must.ts': file('export const must = 1;\n'),
    });
    expect(attestation.contents).toBeUndefined();
  });
});

// ── the developer resubmits after an edit ────────────────────────────────────

describe('a developer that edits a cited file and resubmits is judged on the new bytes', () => {
  let worktree: string;

  beforeEach(async () => {
    registerDecisionMemory(new FakeDecisionMemory());
    worktree = await mkdtemp(path.join(tmpdir(), 'rogo-evidence-dev-'));
    await mkdir(path.join(worktree, 'src'));
  });

  afterEach(async () => {
    resetDecisionMemory();
    await rm(worktree, { recursive: true, force: true });
  });

  // The developer's own contract — its capability, its gate — with one rule more that reads the
  // bytes: a cited file that still says UNFINISHED is refused.
  const contract: SubmitGateContract<SubmitFileChangesInput, DeveloperGateContext> = {
    id: developerContract.id,
    submitTool: developerContract.submitTool,
    schema: developerContract.schema,
    ...(developerContract.answersObligations !== undefined && {
      answersObligations: developerContract.answersObligations,
    }),
    gate: (payload, ctx) =>
      developerContract.gate(payload, ctx) ??
      (textOf(ctx.documents?.contents?.get('src/change.ts'))?.includes('UNFINISHED') === true
        ? 'src/change.ts still says UNFINISHED'
        : null),
  };

  it('refuses the first submit and accepts the resubmit, in one session', async () => {
    const persister = new FakeArtifactPersister(createInMemoryStore());
    const ctx = await developerContract.buildGateContext({
      worktreePath: worktree,
      crDocsDir: path.join(worktree, '_rogo/change-requests/CR-7-dev'),
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister,
      priorOutputs: {},
      stepParameters: {},
      documentProfile: profile(doc({ id: 'check.change', body: '## Items\n\n1. The change.' })),
    });
    const rejections: string[] = [];
    const accepted: DeveloperGateContext[] = [];
    const inner: SessionToolDefinition = {
      name: contract.submitTool,
      description: '',
      inputSchema: {},
      handler: () => Promise.resolve({ submitted: true }),
    };
    const tool = gateSubmit(
      inner,
      contract,
      ctx,
      (_rejection: SubmitRejection, reason) => {
        rejections.push(reason);
        return Promise.resolve();
      },
      undefined,
      { worktreeRoot: worktree, onAccepted: (judged) => accepted.push(judged) },
    );
    const payload = {
      ...nullFileChangesPayload('minimal'),
      documentConformance: [
        {
          documentId: 'check.change',
          status: 'holds',
          locator: 'src/change.ts:1 — export const change = 1;',
        },
      ],
    };

    await writeFile(
      path.join(worktree, 'src', 'change.ts'),
      'export const change = 1; // UNFINISHED\n',
    );
    await expect(tool.handler(payload, {} as never)).rejects.toThrow('still says UNFINISHED');

    await writeFile(path.join(worktree, 'src', 'change.ts'), 'export const change = 1;\n');
    await expect(tool.handler(payload, {} as never)).resolves.toEqual({ submitted: true });

    expect(rejections).toEqual(['src/change.ts still says UNFINISHED']);
    // The projection is handed the context the accepted payload was judged with (1.6).
    expect(accepted.map((judged) => judged.documents?.contents?.get('src/change.ts'))).toEqual([
      file('export const change = 1;\n'),
    ]);
  });

  // The developer's own contract, unchanged: what refuses is the quote_line check itself (1.4).
  it('the real quote check refuses a stale quote; the edit makes the same resubmit pass', async () => {
    const ctx = await developerGateContext(worktree, '## Items\n\n1. The change.');
    const rejections: { rejection: SubmitRejection; reason: string }[] = [];
    const accepted: DeveloperGateContext[] = [];
    const tool = gateSubmit(
      acceptingTool(developerContract.submitTool),
      developerContract,
      ctx,
      (rejection: SubmitRejection, reason) => {
        rejections.push({ rejection, reason });
        return Promise.resolve();
      },
      undefined,
      { worktreeRoot: worktree, onAccepted: (judged) => accepted.push(judged) },
    );
    const payload = {
      ...nullFileChangesPayload('minimal'),
      documentConformance: [
        {
          documentId: 'check.change',
          status: 'holds',
          locator: 'src/existing.ts:2 — export const change = 1;',
        },
      ],
    };

    // The cited line still holds the old code: the quote is not within the window of line 2.
    await writeFile(
      path.join(worktree, 'src', 'existing.ts'),
      '// header\nexport const change = 0;\n',
    );
    await expect(tool.handler(payload, {} as never)).rejects.toThrow('export const change = 0;');

    // The developer edits the cited line in the same session and sends the same payload again.
    await writeFile(
      path.join(worktree, 'src', 'existing.ts'),
      '// header\nexport const change = 1;\n',
    );
    await expect(tool.handler(payload, {} as never)).resolves.toEqual({ submitted: true });

    expect(rejections.map((entry) => entry.rejection.codes)).toEqual([['quote_line_mismatch']]);
    expect(rejections[0]?.rejection.obligationIds).toEqual(['check.change#1']);
    expect(accepted.map((judged) => judged.documents?.contents?.get('src/existing.ts'))).toEqual([
      file('// header\nexport const change = 1;\n'),
    ]);
  });

  // 1.6 — the stored output stamps a citation of the developer's own created file `checked`,
  // as the rule judged it: the file is not on disk, so only `written` resolves it.
  it('its stored output stamps a citation of a file it creates checked', async () => {
    const ctx = await developerGateContext(worktree, '## Items\n\n1. The change.', 'cite_file');
    const payload: SubmitFileChangesInput = {
      ...nullFileChangesPayload('minimal'),
      documentConformance: [
        {
          documentId: 'check.change',
          status: 'holds',
          items: [{ n: 1, status: 'holds', locator: 'src/change.ts' }],
        },
      ],
    };
    const judged = await judgedGateContext(developerContract, payload, ctx, worktree);
    expect(judged.documents?.written?.map((file) => file.path)).toEqual([
      'src/change.ts',
      'src/change.spec.ts',
    ]);
    const output = outputOf(developerContract, payload, judged);
    const [row] = output.documentConformance as VerifiedDocumentConformance[];
    expect(row?.items?.map((item) => item.verified)).toEqual(['checked']);
  });
});

// A developer's gate context for one `check.change` document, built by its own contract.
async function developerGateContext(
  worktree: string,
  body: string,
  evidence: CompiledDocument['evidence'] = 'quote_line',
): Promise<DeveloperGateContext> {
  return await developerContract.buildGateContext({
    worktreePath: worktree,
    crDocsDir: path.join(worktree, '_rogo/change-requests/CR-7-dev'),
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
    stepParameters: {},
    documentProfile: profile(doc({ id: 'check.change', body, evidence })),
  });
}

function acceptingTool(name: string): SessionToolDefinition {
  return {
    name,
    description: '',
    inputSchema: {},
    handler: () => Promise.resolve({ submitted: true }),
  };
}
