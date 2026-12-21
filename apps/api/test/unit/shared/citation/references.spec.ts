// `references` (_plans/model-step-tools/model-step-tools.md, 10.6): where a symbol is used apart
// from where it is declared — each call, each place it is passed or registered, each import and
// re-export (a barrel), each use as a type — read from the parse, so a string or a comment is never
// one; any other file by whole-word lines. And the claim verifier's host: its run is handed
// `quote_at`, `locate_symbol` and `references` over the worktree it reads, and its question names
// them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type IHeadlessAgentRunner,
  type RunParams,
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolContext } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { noRun } from '../../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { SubscriptionClaimVerifier } from '../../../../src/models/infrastructure/agents/subscriptions/SubscriptionClaimVerifier.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../../src/platform/core/ports/FrozenSettings.port.js';
import {
  registerSettings,
  resetSettings,
} from '../../../../src/platform/core/ports/Settings.port.js';
import { type CitationReads, references } from '../../../../src/shared/core/citation-reads.js';
import { referencesIn } from '../../../../src/shared/core/domain/citation/index.js';
import { FakeFrozenSettings } from '../../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import {
  CLAIM_VERIFIER_CODE_SERVER,
  citationRunTools,
  claimVerifierCodeServer,
} from '../../../../src/shared/features/agent-tools/citation.js';
import { verifierAgentOf } from '../../../_helpers/claim-verifier-agent.js';

const FILES = new Map<string, string>([
  [
    'src/judge.ts',
    [
      "import { registerAskJudge } from './port.js';",
      '',
      '// registerAskJudge is called at boot',
      'export function registerAskJudge(impl: Judge): void {',
      '  holder.impl = impl;',
      '}',
      'const text = "registerAskJudge";',
      '',
    ].join('\n'),
  ],
  [
    'src/wiring.ts',
    [
      "import { registerAskJudge, type Judge } from './judge.js';",
      '',
      'export function wire(judge: Judge): void {',
      '  registerAskJudge(judge);',
      '  hooks.push(registerAskJudge);',
      '  boot({ start: registerAskJudge });',
      '}',
      '',
    ].join('\n'),
  ],
  ['src/index.ts', "export { registerAskJudge } from './judge.js';\n"],
  ['docs/notes.md', 'Call registerAskJudge once.\nregisterAskJudgeLater is another.\n'],
]);

const reads: CitationReads = {
  readWorking: (path) => Promise.resolve(FILES.get(path) ?? null),
  listWorking: () => Promise.resolve([...FILES.keys()]),
};

describe('referencesIn (10.6)', () => {
  it('a script: its calls, what passes it on, its imports; never its declaration, a comment or a string', () => {
    expect(
      referencesIn('src/wiring.ts', FILES.get('src/wiring.ts') ?? '', 'registerAskJudge'),
    ).toEqual([
      {
        line: 1,
        kind: 'import',
        text: "import { registerAskJudge, type Judge } from './judge.js';",
      },
      { line: 4, kind: 'call', text: 'registerAskJudge(judge);' },
      { line: 5, kind: 'passed', text: 'hooks.push(registerAskJudge);' },
      { line: 6, kind: 'passed', text: 'boot({ start: registerAskJudge });' },
    ]);
    expect(
      referencesIn('src/judge.ts', FILES.get('src/judge.ts') ?? '', 'registerAskJudge'),
    ).toEqual([{ line: 1, kind: 'import', text: "import { registerAskJudge } from './port.js';" }]);
  });

  it('a barrel’s re-export, a member by its name, and a markdown file by whole words', () => {
    expect(
      referencesIn('src/index.ts', FILES.get('src/index.ts') ?? '', 'registerAskJudge'),
    ).toEqual([
      { line: 1, kind: 're_export', text: "export { registerAskJudge } from './judge.js';" },
    ]);
    expect(referencesIn('src/judge.ts', FILES.get('src/judge.ts') ?? '', 'holder.impl')).toEqual([
      { line: 5, kind: 'reference', text: 'holder.impl = impl;' },
    ]);
    expect(
      referencesIn('docs/notes.md', FILES.get('docs/notes.md') ?? '', 'registerAskJudge'),
    ).toEqual([{ line: 1, kind: 'mention', text: 'Call registerAskJudge once.' }]);
  });
});

describe('references over the working tree (10.6)', () => {
  it('calls first, then what passes it on, counted by kind; `kinds` keeps only those', async () => {
    const all = (await references(reads, 'registerAskJudge', {})) as {
      counts: Record<string, number>;
      references: { path: string; kind: string; line: number }[];
    };
    expect(all.references[0]).toMatchObject({ path: 'src/wiring.ts', kind: 'call', line: 4 });
    expect(all.counts).toEqual({ import: 2, call: 1, passed: 2, re_export: 1, mention: 1 });
    const calls = (await references(reads, 'registerAskJudge', { kinds: ['call'] })) as {
      references: unknown[];
    };
    expect(calls.references).toHaveLength(1);
  });

  it('is a run tool beside the other citation tools', () => {
    expect(citationRunTools.map((tool) => tool.name)).toEqual([
      'check_citation',
      'quote_at',
      'locate_symbol',
      'references',
    ]);
  });
});

describe('the claim verifier’s host (10.6)', () => {
  beforeEach(() => {
    registerFrozenSettings(new FakeFrozenSettings());
    registerSettings(new FakeSettings());
  });
  afterEach(() => {
    resetHeadlessRunners();
    resetFrozenSettings();
    resetSettings();
  });

  it('hands its run quote_at, locate_symbol and references over the worktree, and names them', async () => {
    const asked: RunParams[] = [];
    const used: unknown[] = [];
    const ctx = {} as SessionToolContext;
    const runner: IHeadlessAgentRunner = {
      run: async (params) => {
        asked.push(params);
        const tool = params.sessionTools?.tools.find((one) => one.name === 'references');
        used.push(await tool?.handler({ name: 'registerAskJudge', kinds: ['call'] }, ctx));
        return { ...noRun(), finalText: JSON.stringify({ answers: [] }) };
      },
    };
    registerHeadlessRunner('codex', runner);
    const cwds: string[] = [];
    const verifier = new SubscriptionClaimVerifier(
      { info: vi.fn(), warn: vi.fn() },
      verifierAgentOf(),
      (cwd) => {
        cwds.push(cwd);
        return claimVerifierCodeServer({ ...reads, responseLimit: responseLimitOf(null) });
      },
    );
    await verifier.verify({
      items: [
        {
          claimId: 'k1',
          kind: 'reachable',
          subject: { path: 'src/judge.ts', symbol: 'registerAskJudge' },
          expected: true,
        },
      ],
      workspace: { cwd: '/worktrees/cr-5' },
      budget: { turnsPerClaim: 10, msPerClaim: 60_000 },
      scope: { repositoryId: 'repo-1', changeRequestId: 'cr-5' },
      maxUpstreamRetries: 0,
    });
    expect(cwds).toEqual(['/worktrees/cr-5']);
    const params = asked[0];
    expect(params?.sessionTools?.serverName).toBe(CLAIM_VERIFIER_CODE_SERVER);
    expect(params?.sessionTools?.tools.map((tool) => tool.name)).toEqual([
      'quote_at',
      'locate_symbol',
      'references',
    ]);
    expect(params?.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(params?.allowedTools).toEqual(
      expect.arrayContaining(['Read', `mcp__${CLAIM_VERIFIER_CODE_SERVER}__references`]),
    );
    expect(params?.prompt).toContain("You also have the citation reader's tools: `quote_at`");
    expect(used[0]).toMatchObject({
      references: [{ path: 'src/wiring.ts', line: 4, kind: 'call' }],
    });
  });
});
