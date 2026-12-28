/* eslint-disable security/detect-non-literal-fs-filename -- paths in a temp tree the spec made */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { askAccessPolicy } from '../../../src/agent-execution/core/assist/access-policy.js';
import { responseLimitOf } from '../../../src/agent-execution/core/ports/session-tool-pager.js';
import type {
  SessionToolContext,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  needsWorkingTreeTools,
  WORKING_TREE_SERVER,
  type WorkingTreeTools,
  withWorkingTreeTools,
} from '../../../src/agent-execution/core/ports/working-tree-tools.js';
import { sessionToolsFor } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { createGrokLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { mergeResolutionContract } from '../../../src/change-requests/core/pipeline/base-conflict/contract.js';
import { STEP_IN_CHAT_TOOLS } from '../../../src/change-requests/core/step-in/chat-common.js';
import { builtInTools } from '../../../src/change-requests/core/structured-contract/build-config.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import {
  listStructuredContracts,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  MAX_CITED_FILES,
  workspaceFileReader,
} from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { listRepoFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { CLAIM_VERIFIER_TOOLS } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionClaimVerifier.js';
import { workingTreeReadTools } from '../../../src/shared/features/agent-tools/search.js';

const CTX = {} as SessionToolContext;
const codex = createCodexLaunchProfile({ dataDir: '/data', codexPath: () => '/codex/bin/codex' });

const workingTreeTools: WorkingTreeTools = (cwd, limit) =>
  workingTreeReadTools({
    readWorking: workspaceFileReader(cwd),
    listWorking: () => listRepoFiles(cwd),
    responseLimit: limit ?? responseLimitOf(null),
  });

interface Caller {
  readonly name: string;
  readonly tools: readonly string[];
  readonly disallowedTools: readonly string[];
  readonly sessionTools?: SessionToolServer;
}

const READ_FILE_ALREADY: SessionToolServer = {
  serverName: 'code_review',
  tools: [
    {
      name: 'read_file',
      description: 'the contract’s own',
      inputSchema: {},
      handler: () => Promise.resolve({ own: true }),
    },
  ],
};

function lookOnlyCallers(): Caller[] {
  resetStructuredContracts();
  registerActivityContracts();
  const contracts = listStructuredContracts()
    .filter((contract) => contract.allowedTools.includes('Read'))
    .filter((contract) => contract.disallowedTools.includes('Bash'))
    .map((contract) => ({
      name: `the ${contract.id} contract`,
      tools: builtInTools(contract.allowedTools),
      disallowedTools: contract.disallowedTools,
      ...(contract.stepTools?.includes('read_file') === true && {
        sessionTools: READ_FILE_ALREADY,
      }),
    }));
  const target = askAccessPolicy('confined').sessionParams(true, []);
  return [
    ...contracts,
    {
      name: 'the claim verifier',
      tools: [...CLAIM_VERIFIER_TOOLS],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      sessionTools: { serverName: 'rogo_code', tools: [] },
    },
    {
      name: 'request intake (cr_intake)',
      tools: builtInTools(crIntakeContract.allowedTools),
      disallowedTools: crIntakeContract.disallowedTools,
    },
    {
      name: 'the step-in chat',
      tools: [...STEP_IN_CHAT_TOOLS],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    },
    {
      name: 'run analysis',
      tools: ['Read', 'Grep', 'Glob'],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      sessionTools: { serverName: 'run_record', tools: [] },
    },
    {
      name: 'the target chat',
      tools: target.tools ?? [],
      disallowedTools: target.disallowedTools ?? [],
    },
    {
      name: 'the merge-resolution proposer',
      tools: builtInTools(mergeResolutionContract.allowedTools),
      disallowedTools: mergeResolutionContract.disallowedTools,
    },
  ];
}

describe('the working-tree tools, mounted where the launch is built', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'working-tree-tools-'));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'src/a.ts'), 'const needle = 1;\n');
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    resetStructuredContracts();
  });

  const callers = lookOnlyCallers();

  it('covers the look-only contracts and the runs outside them', () => {
    const names = callers.map((caller) => caller.name);
    for (const id of [
      'design_triage',
      'planning_triage',
      'solution_design',
      'detailed_design',
      'release_plan',
      'code_review',
      'cr_review',
      'request_intake',
    ])
      expect(names.some((name) => name.includes(id))).toBe(true);
    expect(names).toEqual(
      expect.arrayContaining([
        'the claim verifier',
        'request intake (cr_intake)',
        'the step-in chat',
        'run analysis',
        'the target chat',
        'the merge-resolution proposer',
      ]),
    );
  });

  it.each(
    callers,
  )('$name reads a file, searches and lists on the Codex profile', async (caller) => {
    const server = sessionToolsFor(
      { profile: codex, workingTreeTools },
      {
        tools: caller.tools,
        disallowedTools: caller.disallowedTools,
        cwd: root,
        ...(caller.sessionTools !== undefined && { sessionTools: caller.sessionTools }),
      },
    );
    const tool = (name: string) => {
      const found = server?.tools.filter((entry) => entry.name === name) ?? [];
      expect(found).toHaveLength(1);
      return (input: Record<string, unknown>) =>
        found[0]?.handler(input, CTX) as Promise<Record<string, unknown>>;
    };
    expect(server?.serverName).toBe(caller.sessionTools?.serverName ?? WORKING_TREE_SERVER);
    if (caller.sessionTools === READ_FILE_ALREADY)
      expect(await tool('read_file')({ path: 'src/a.ts' })).toEqual({ own: true });
    else
      expect((await tool('read_file')({ path: 'src/a.ts' }))['content']).toBe(
        '1: const needle = 1;',
      );
    expect((await tool('search_files')({ query: 'needle' }))['matches']).toEqual([
      { path: 'src/a.ts', line: 1, text: 'const needle = 1;' },
    ]);
    expect((await tool('list_files')({}))['paths']).toEqual(['src/a.ts']);
  });

  it('reads and searches every file of a tree larger than a submission may cite', async () => {
    const big = mkdtempSync(path.join(tmpdir(), 'working-tree-tools-big-'));
    try {
      const count = MAX_CITED_FILES * 3;
      const names = Array.from({ length: count }, (_, n) => `f${String(n).padStart(3, '0')}.ts`);
      for (const name of names) writeFileSync(path.join(big, name), 'const needle = 1;\n');
      const tools = workingTreeTools(big);
      const call = async (name: string, input: Record<string, unknown>) =>
        (await tools.find((tool) => tool.name === name)?.handler(input, CTX)) as Record<
          string,
          unknown
        >;
      expect((await call('search_files', { query: 'needle' }))['matches']).toHaveLength(count);
      const last = names.at(-1);
      expect((await call('read_file', { path: last }))['content']).toBe('1: const needle = 1;');
      writeFileSync(path.join(big, String(last)), 'const changed = 2;\n');
      expect((await call('read_file', { path: last }))['content']).toBe('1: const changed = 2;');
    } finally {
      rmSync(big, { recursive: true, force: true });
    }
  });

  it('gives nothing to a run permitted no reading tool, or told to do without them', () => {
    const none = { cwd: root, tools: [] as string[], disallowedTools: [] as string[] };
    expect(sessionToolsFor({ profile: codex, workingTreeTools }, none)).toBeUndefined();
    expect(
      sessionToolsFor(
        { profile: codex, workingTreeTools },
        { cwd: root, disallowedTools: ['Read', 'Grep', 'Glob'] },
      ),
    ).toBeUndefined();
    expect(sessionToolsFor({ profile: codex }, { cwd: root })).toBeUndefined();
  });

  it('changes nothing for a harness with its own reading tools', () => {
    for (const profile of [
      createDshLaunchProfile({ dataDir: '/data' }),
      createGrokLaunchProfile({ dataDir: '/data' }),
    ]) {
      expect(
        needsWorkingTreeTools(profile.untranslatedTools, { tools: null, disallowedTools: [] }),
      ).toBe(false);
      expect(
        sessionToolsFor(
          { profile, workingTreeTools },
          { cwd: root, sessionTools: READ_FILE_ALREADY },
        ),
      ).toBe(READ_FILE_ALREADY);
    }
  });

  it('a server that gains file tools is no longer data only; one that gains none is left as it is', () => {
    const tools = workingTreeTools(root);
    const dataOnly: SessionToolServer = { serverName: 'judge', dataOnly: true, tools: [] };
    expect(withWorkingTreeTools(dataOnly, tools).dataOnly).toBeUndefined();
    const full: SessionToolServer = { serverName: 'full', dataOnly: true, tools };
    expect(withWorkingTreeTools(full, tools)).toBe(full);
  });
});
