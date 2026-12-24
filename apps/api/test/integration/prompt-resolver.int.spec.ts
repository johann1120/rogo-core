/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { reviseFileChangesSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import {
  activityLeadBlocks,
  activityPromptBlocks,
  activityTypeDefinition,
} from '../../src/change-requests/core/activities/activity-types.js';
import { developerContract } from '../../src/change-requests/core/activities/developer/index.js';
import { reviseVariantOf } from '../../src/change-requests/core/structured-contract/revise-merge.js';
import {
  EmptyPromptError,
  PromptResolver,
} from '../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { FakeArtifactPersister } from '../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { buildTestApp, resetAllPorts } from './_setup.js';

// What `developer` declares in its definition — the resolver reads the code
// registry, so the fixture must match it. A drift here fails loudly rather
// than quietly asserting the wrong shape.
const DEVELOPER_BLOCKS = activityPromptBlocks('developer');
// The blocks that go BEFORE the template. Position is what they are for, so
// the fixture keeps them separate from the appended ones.
const DEVELOPER_LEAD = activityLeadBlocks('developer');

const STUB_CONTEXT = (worktreePath: string): AgentContext => ({
  correlationId: 'corr-1',
  activityType: 'developer',
  activityRecordId: 'record-1',
  changeRequestId: 'cr-1',
  changeRequestNumber: 42,
  changeRequestTitle: 'My CR Title',
  changeRequestSlug: 'my-cr-title',
  changeRequestBranch: 'feature/cr-42-my-cr-title',
  repositoryId: 'repo-1',
  repositoryName: 'test-repo',
  worktreePath,
  crDocsDir: `${worktreePath}/_rogo/change-requests/CR-42-my-cr-title`,
  activityRole: 'coder',
  activityOutputShape: 'code_change',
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
  agentConfig: {
    id: 'agent-1',
    name: 'stub',
    type: 'null',
    mode: null,
    harness: 'none',
    effort: null,
    model: null,
    modelEntryId: null,
    fallbackEntryIds: [],
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
    parameters: {},
  },
});

describe('PromptResolver', () => {
  let promptRoot: string;
  let worktreeRoot: string;

  beforeEach(async () => {
    buildTestApp();
    promptRoot = await mkdtemp(path.join(tmpdir(), 'rogo-prompts-'));
    worktreeRoot = await mkdtemp(path.join(tmpdir(), 'rogo-worktree-'));
    // The shared blocks `developer` declares. A real PROMPT_ROOT always has
    // them; a resolver that found none would throw, which is the point of the
    // last test in this file.
    await mkdir(path.join(promptRoot, '_blocks'), { recursive: true });
    await Promise.all([
      ...DEVELOPER_BLOCKS.map((b, i) =>
        writeFile(path.join(promptRoot, '_blocks', b), `BLOCK${String(i)}`),
      ),
      ...DEVELOPER_LEAD.map((b, i) =>
        writeFile(path.join(promptRoot, '_blocks', b), `LEAD${String(i)}`),
      ),
    ]);
  });

  afterEach(async () => {
    resetAllPorts();
    await Promise.all([
      rm(promptRoot, { recursive: true, force: true }),
      rm(worktreeRoot, { recursive: true, force: true }),
    ]);
  });

  it.each([
    'solution_architect',
    'detailed_design',
    'release_planner',
    'developer',
    ...['design_review', 'detailed_design_review', 'plan_review', 'code_review'].flatMap((family) =>
      [1, 2, 3].map((level) => `${family}_l${String(level)}`),
    ),
    'cr_reviewer',
  ])('renders pinned instructions only for the participating level: %s', async (activityType) => {
    const realRoot = fileURLToPath(new URL('../../../../_docs/prompts/', import.meta.url));
    const resolver = new PromptResolver(realRoot);
    const context = {
      ...STUB_CONTEXT(worktreeRoot),
      activityType,
      structuredContract: activityTypeDefinition(activityType)?.structuredContract ?? null,
    };
    const original = await resolver.resolve(activityType, context);
    const pinned = await resolver.resolve(activityType, {
      ...context,
      stepParameters: { findingProtocol: 2 },
    });
    if (activityType === 'cr_reviewer') {
      expect(pinned).toBe(original);
    } else if (activityType.includes('_review_')) {
      expect(pinned).toContain('## Blocking findings and their evidence');
      for (const field of [
        'missedOriginal',
        'phaseBase',
        'sinceReview',
        'predecessor',
        'reopens',
        'accepted_dispute',
      ])
        expect(pinned).toContain(field);
      expect(pinned).not.toContain('When the message lists no obligations, a defect');
      expect(original).not.toContain('missedOriginal');
    } else {
      expect(pinned).toContain(
        activityType === 'developer' ? 'Do not invent a change' : 'Do not invent edits',
      );
      const ownRevise =
        activityType === 'developer'
          ? 'Cited locations are evidence.'
          : 'Fix the failed entries on top of it';
      expect(pinned).not.toContain(ownRevise);
      expect(pinned.match(/## When you revise/gu)).toHaveLength(1);
      expect(original).toContain(ownRevise);
    }
  });

  it('delivers the environment task rule from the real developer prompt and its declared block', async () => {
    const realRoot = fileURLToPath(new URL('../../../../_docs/prompts/', import.meta.url));
    const text = await new PromptResolver(realRoot).resolve(
      'developer',
      STUB_CONTEXT(worktreeRoot),
    );

    expect(DEVELOPER_BLOCKS).toContain('developer-environment.md');
    expect(text.match(/## When the checks environment is broken/g)).toHaveLength(1);
    expect(text).toContain('call `ask_person` with a `task`');
    expect(text).toContain('a required key is missing or empty');
    expect(text).toContain('a service is down');
    expect(text).toContain('the stack cannot boot');
    expect(text).toContain('Never report that environment failure as a blocked step.');
    expect(text).toContain("the person's answer resumes your session");
    expect(text).toContain('A check broken by your code is yours to fix');
    expect(text).toContain('A genuinely impossible step for another reason is **blocked**');
    expect(text).not.toContain('If a step cannot be done, it is **blocked**');
  });

  it('keeps the environment task instruction in live progress, initial submit and revise submit tools', () => {
    const input = {
      worktreePath: worktreeRoot,
      crDocsDir: `${worktreeRoot}/_rogo/change-requests/CR-42-my-cr-title`,
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      persister: new FakeArtifactPersister(createInMemoryStore()),
    };
    // `report_step` is offered only inside a phase (final-review-sends-fixes-to-developer 2.1).
    const full = developerContract.buildTools({ ...input, phaseId: 'phase-1', planPhaseId: 'P1' });
    const revised = reviseVariantOf(developerContract, reviseFileChangesSchema).buildTools(input);
    for (const [config, names] of [
      [full, ['report_step', 'submit_file_changes']],
      [revised, ['submit_file_changes']],
    ] as const) {
      for (const name of names) {
        const tool = config.sessionTools.tools.find((candidate) => candidate.name === name);
        expect(tool?.description).toContain('ask_person `task`');
        expect(tool?.description).toContain(
          'missing or empty key, service down, stack cannot boot',
        );
        expect(tool?.description).toContain('never a blocked step');
        expect(tool?.description).toContain('Resume the checks after the answer.');
      }
    }
    expect(
      revised.sessionTools.tools.find((tool) => tool.name === 'submit_file_changes')?.description,
    ).toContain('THIS RUN IS A REVISE');
  });

  it('falls back to PROMPT_ROOT when the worktree override is absent', async () => {
    await writeFile(
      path.join(promptRoot, 'developer.md'),
      'Hello CR #{crNumber} ({crTitle}) on {repositoryName}',
    );
    const resolver = new PromptResolver(promptRoot);
    const text = await resolver.resolve('developer', STUB_CONTEXT(worktreeRoot));
    expect(text).toBe(
      [
        ...DEVELOPER_LEAD.map((_, i) => `LEAD${String(i)}`),
        'Hello CR #42 (My CR Title) on test-repo',
        ...DEVELOPER_BLOCKS.map((_, i) => `BLOCK${String(i)}`),
      ].join('\n\n'),
    );
  });

  it('prefers the worktree override over PROMPT_ROOT', async () => {
    await writeFile(path.join(promptRoot, 'developer.md'), 'GLOBAL');
    const overrideDir = path.join(worktreeRoot, '_docs', 'prompts');
    await mkdir(overrideDir, { recursive: true });
    await writeFile(path.join(overrideDir, 'developer.md'), 'OVERRIDE');

    const resolver = new PromptResolver(promptRoot);
    const text = await resolver.resolve('developer', STUB_CONTEXT(worktreeRoot));
    expect(text).toContain('OVERRIDE');
  });

  // run-logging 5.3 — old: a blank template went out as a prompt of shared blocks and no
  // instructions (or as nothing at all); new: it is refused, named, before any model runs.
  it.each([
    ['empty', ''],
    ['blank', '  \n\t\n'],
  ])('refuses a template that resolves %s with EmptyPromptError', async (_kind, content) => {
    await writeFile(path.join(promptRoot, 'developer.md'), content);
    const resolver = new PromptResolver(promptRoot);
    const resolving = resolver.resolve('developer', STUB_CONTEXT(worktreeRoot));
    await expect(resolving).rejects.toBeInstanceOf(EmptyPromptError);
    await expect(resolving).rejects.toThrow(/developer.*resolves empty/);
  });

  it('throws with both attempted paths when the template is missing in both', async () => {
    const resolver = new PromptResolver(promptRoot);
    await expect(resolver.resolve('developer', STUB_CONTEXT(worktreeRoot))).rejects.toThrow(
      /not found.*developer\.md/i,
    );
  });

  it('appends declared blocks in declared order, and PREPENDS the lead blocks', async () => {
    await writeFile(path.join(promptRoot, 'developer.md'), 'BODY');
    const resolver = new PromptResolver(promptRoot);
    const text = await resolver.resolve('developer', STUB_CONTEXT(worktreeRoot));
    expect(text.split('\n\n')).toEqual([
      ...DEVELOPER_LEAD.map((_, i) => `LEAD${String(i)}`),
      'BODY',
      ...DEVELOPER_BLOCKS.map((_, i) => `BLOCK${String(i)}`),
    ]);
  });

  // The whole point of the second field: a rule the model must read before it
  // decides what to do cannot sit 7 KB down the prompt (3a/3c).
  it('every structured activity leads with the submit-contract block', () => {
    expect(DEVELOPER_LEAD).toContain('deliver-by-submitting.md');
  });

  // A lead block names the call it is talking about, rather than leaving the
  // model to work out which of its tools is the deliverable (3b) — by the name
  // the model's tool list shows (pipeline-efficiency #1).
  it('interpolates {submitTool} into a lead block', async () => {
    await writeFile(path.join(promptRoot, 'developer.md'), 'BODY');
    await writeFile(
      path.join(promptRoot, '_blocks', DEVELOPER_LEAD[0] ?? ''),
      'Call {submitTool} exactly once.',
    );
    const resolver = new PromptResolver(promptRoot);
    const context = { ...STUB_CONTEXT(worktreeRoot), structuredContract: 'developer@1' };
    const text = await resolver.resolve('developer', context);
    expect(text.startsWith('Call mcp__rogo_developer__submit_file_changes exactly once.')).toBe(
      true,
    );
  });

  it('throws when a declared LEAD block is missing on disk', async () => {
    await writeFile(path.join(promptRoot, 'developer.md'), 'BODY');
    await rm(path.join(promptRoot, '_blocks', DEVELOPER_LEAD[0] ?? ''), { force: true });
    const resolver = new PromptResolver(promptRoot);
    await expect(resolver.resolve('developer', STUB_CONTEXT(worktreeRoot))).rejects.toThrow(
      /declares prompt block/i,
    );
  });

  // A prompt silently short one of its rules is a behaviour change nothing
  // else would surface — so a declared-but-missing block fails loud.
  it('throws when a declared block is missing on disk', async () => {
    await writeFile(path.join(promptRoot, 'developer.md'), 'BODY');
    await rm(path.join(promptRoot, '_blocks', DEVELOPER_BLOCKS[1] ?? ''), { force: true });
    const resolver = new PromptResolver(promptRoot);
    await expect(resolver.resolve('developer', STUB_CONTEXT(worktreeRoot))).rejects.toThrow(
      /declares prompt block/i,
    );
  });

  it('changes the prompt hash when a block changes', async () => {
    await writeFile(path.join(promptRoot, 'developer.md'), 'BODY');
    const resolver = new PromptResolver(promptRoot);
    const before = await resolver.resolveWithMeta('developer', STUB_CONTEXT(worktreeRoot));
    await writeFile(path.join(promptRoot, '_blocks', DEVELOPER_BLOCKS[0] ?? ''), 'EDITED');
    const after = await resolver.resolveWithMeta('developer', STUB_CONTEXT(worktreeRoot));
    expect(after.promptHash).not.toBe(before.promptHash);
    // The TEMPLATE did not change, so its git blob sha must not move — the two
    // fingerprints answer different questions and only one of them should.
    expect(after.templateSha).toBe(before.templateSha);
  });
});
