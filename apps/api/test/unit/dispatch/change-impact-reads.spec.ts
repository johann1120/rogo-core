// Change-impact asks read documents on demand (_plans/model-step-tools/model-step-tools.md, 10.4):
// the selected documents are optional evidence, so admission no longer refuses a large design
// before the model runs — the evidence's 19-part case (19 parts, 344,725 characters, refused
// `evidence_unsupported` on prod) is admitted in one execution — and the judgement reads
// `landed_overlap` (each landed commit against the change request's own files and lines),
// `landed_diff` and `design_section` beside the required parts.

import type { LandedCommit as SchemaLandedCommit } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  designSection,
  landedDiff,
  landedOverlap,
} from '../../../src/dispatch/core/design-currency/impact-reads.js';
import {
  changeImpactEvidence,
  changeImpactTools,
  type JudgeInput,
  judgeResult,
} from '../../../src/dispatch/core/design-currency/judge.js';
import type { ILandedChanges } from '../../../src/dispatch/core/ports/LandedChanges.port.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { prepareEvidenceExecution } from '../../../src/models/core/ask/evidence-execution.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import type { CompletionRequest } from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  crId,
  dcr,
  landedCommit,
  REPO,
  sha,
} from '../../_helpers/dispatch.js';

const context: SessionToolContext = {
  callId: 'impact',
  emitEvent: () => {
    throw new Error('no events');
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
};

function shown(n: number, areas: Record<string, number>, subject: string): SchemaLandedCommit {
  const commit = landedCommit(n, areas, { subject });
  return {
    repositoryId: REPO,
    sha: commit.sha,
    at: commit.at,
    subject: commit.subject,
    changeRequest: null,
    functionalAreas: commit.functionalAreas,
  };
}

const LANDED = [shown(1, { refunds: 2 }, 'Move the refund amount'), shown(2, { docs: 1 }, 'Docs')];

const DIFF_1 = [
  'diff --git a/src/refunds/amount.ts b/src/refunds/amount.ts',
  '--- a/src/refunds/amount.ts',
  '+++ b/src/refunds/amount.ts',
  '@@ -10,4 +10,6 @@',
  '-old',
  '+new',
  'diff --git a/src/ledger/post.ts b/src/ledger/post.ts',
  '--- a/src/ledger/post.ts',
  '+++ b/src/ledger/post.ts',
  '@@ -1,2 +1,2 @@',
  '-a',
  '+b',
  '',
].join('\n');

// What each landed commit changed, as the bare clone would say.
const changes: ILandedChanges & { reads: string[] } = {
  reads: [],
  of(_repositoryId, at) {
    this.reads.push(at);
    if (at === sha(1))
      return Promise.resolve({
        parent: sha(0),
        files: ['src/refunds/amount.ts', 'src/ledger/post.ts'],
        diff: DIFF_1,
      });
    if (at === sha(2)) return Promise.resolve({ parent: sha(1), files: ['README.md'], diff: '' });
    return Promise.resolve(null);
  },
};

const CR = dcr(1, {
  started: true,
  station: 'plan',
  declared: ['refunds'],
  files: { paths: ['src/refunds/amount.ts', 'src/refunds/view.tsx'], incomplete: [] },
});

function input(over: Partial<JudgeInput> = {}): JudgeInput {
  return {
    customerId: CUSTOMER,
    changeRequest: { ...CR, changedLines: { 'src/refunds/amount.ts': [[12, 14]] } },
    sinceKey: sha(80),
    headSha: sha(2),
    landed: LANDED,
    brief: '# Partial refunds\n\nLet a person refund part of a charge.',
    documents: [
      {
        path: '_rogo/changes/CR-1/design/design.md',
        content: '# Design\n\n## Requirements\n\nRefund part.\n\n## Approach\n\nRead the amount.\n',
      },
      {
        path: 'accepted/detailed_design/r1.json',
        content: JSON.stringify({ files: ['src/refunds/amount.ts'], approach: 'Read it.' }),
      },
    ],
    merged: new Map(),
    ...over,
  };
}

describe('the change-impact reads (10.4)', () => {
  it('landed_overlap: each landed commit, the files it shares with the change request and the lines in common', async () => {
    const overlap = await landedOverlap(input().changeRequest, LANDED, changes);
    expect(overlap.own).toEqual({ state: 'complete', count: 2 });
    expect(overlap.commits.map((commit) => [commit.sha, commit.common, commit.sameLines])).toEqual([
      [sha(1), ['src/refunds/amount.ts'], [{ path: 'src/refunds/amount.ts', ranges: [[12, 13]] }]],
      [sha(2), [], []],
    ]);
    expect(overlap.commits[0]?.collidesOn).toEqual(['refunds']);
    expect(overlap.says).toContain('1 shares a file with it, 1 the same lines');
  });

  it('landed_overlap says when the change request’s own files are not known', async () => {
    const unknown = await landedOverlap({ ...CR, files: null, changedLines: {} }, LANDED, changes);
    expect(unknown.own.state).toBe('unknown');
    expect(unknown.says).toContain('cannot be ruled out');
  });

  it('landed_diff: one landed commit’s change to one file; another commit or file refused', async () => {
    const diff = await landedDiff(REPO, LANDED, changes, sha(1).slice(0, 12), 'src/ledger/post.ts');
    expect(diff).toMatchObject({ sha: sha(1), path: 'src/ledger/post.ts', cut: false });
    expect(diff.diff).toContain('@@ -1,2 +1,2 @@');
    expect(diff.diff).not.toContain('refunds');
    await expect(landedDiff(REPO, LANDED, changes, sha(9), 'x.ts')).rejects.toThrow(
      /not a landed commit/,
    );
    await expect(landedDiff(REPO, LANDED, changes, sha(1), 'nope.ts')).rejects.toThrow(
      /did not change nope.ts; it changed: src\/refunds\/amount.ts/,
    );
  });

  it('design_section: a markdown section by heading, a record’s field by name, or the sections', () => {
    const { documents } = input();
    expect(designSection(documents, '_rogo/changes/CR-1/design/design.md')).toMatchObject({
      sections: [{ name: '# Design' }, { name: '## Requirements' }, { name: '## Approach' }],
    });
    expect(designSection(documents, '_rogo/changes/CR-1/design/design.md', '## Approach')).toEqual({
      path: '_rogo/changes/CR-1/design/design.md',
      section: 'Approach',
      text: '## Approach\n\nRead the amount.',
      cut: false,
    });
    expect(designSection(documents, 'accepted/detailed_design/r1.json', 'files')).toMatchObject({
      section: 'files',
      text: '[\n "src/refunds/amount.ts"\n]',
    });
    expect(() => designSection(documents, 'accepted/detailed_design/r1.json', 'risks')).toThrow(
      /no field risks; its fields: files, approach/,
    );
    expect(() => designSection(documents, 'missing.md')).toThrow(/No selected document/);
  });

  it('the documents are optional evidence; the required parts are the subject, brief, landed, merged and instructions', async () => {
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
    try {
      const parts = await changeImpactEvidence(input());
      expect(parts.filter((part) => part.required !== false).map((part) => part.name)).toEqual([
        'subject',
        'brief',
        'landed',
        'merged',
        'repository_instructions',
      ]);
      expect(parts.filter((part) => part.required === false).map((part) => part.name)).toEqual([
        'document:0',
        'document:1',
      ]);
    } finally {
      resetFunctionalAreaStore();
    }
  });

  it('serves landed_overlap, landed_diff and design_section; design_section alone without git', () => {
    expect(changeImpactTools(input(), { landedChanges: changes }).map((t) => t.name)).toEqual([
      'landed_overlap',
      'landed_diff',
      'design_section',
    ]);
    expect(changeImpactTools(input()).map((t) => t.name)).toEqual(['design_section']);
  });
});

// The evidence's 19-part case: 5 required parts and 14 accepted documents, 344,725 characters in
// all — the size prod refused (`evidence_unsupported`) before the model ran.
function nineteenParts(): JudgeInput {
  const fixed = input({ documents: [] });
  const target = 344_725;
  const fixedChars = fixed.brief.length + JSON.stringify(fixed.landed).length + 2000;
  const each = Math.floor((target - fixedChars) / 14);
  return input({
    documents: Array.from({ length: 14 }, (_, index) => ({
      path: `accepted/solution_architect/r${String(index)}.json`,
      content: JSON.stringify({ section: 'x'.repeat(each - 20) }),
    })),
  });
}

describe('admission of the 19-part case (10.4)', () => {
  // A 400k-token context: the required input a fifth short of it, conservatively counted.
  const routes = new Map([
    ['agent', { billed: false, tools: true, capabilities: { contextWindow: 400_000 } }],
  ]);

  beforeEach(async () => {
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
  });
  afterEach(() => {
    resetFunctionalAreaStore();
  });

  it('is 19 parts of about 344,725 characters', async () => {
    const parts = await changeImpactEvidence(nineteenParts());
    expect(parts).toHaveLength(19);
    const total = parts.reduce((sum, part) => sum + part.content.length, 0);
    expect(total).toBeGreaterThan(340_000);
    expect(total).toBeLessThan(350_000);
  });

  it('is admitted with the documents optional, and was refused with them required', async () => {
    const parts = await changeImpactEvidence(nineteenParts());
    const execution = await new FakeModelCompletion(routes).prepare({
      route: 'agent',
      model: 'ask',
    });
    if (execution === null) throw new Error('no execution');
    const admitted = prepareEvidenceExecution({
      purpose: 'change_impact',
      parts,
      execution,
      initialPromptBytes: 8000,
      onExhausted: () => {
        // nothing to stop: admission only
      },
      tools: changeImpactTools(nineteenParts(), { landedChanges: changes }),
    });
    expect(admitted.ok ? null : admitted.detail).toBeNull();
    const asBefore = prepareEvidenceExecution({
      purpose: 'change_impact',
      parts: parts.map((part) => ({ ...part, required: true })),
      execution,
      initialPromptBytes: 8000,
      onExhausted: () => {
        // nothing to stop: admission only
      },
    });
    expect(asBefore.ok ? null : asBefore.detail).toMatch(
      /^Required input needs \d+ conservative bytes/,
    );
  });
});

// A model that reads the index and every required part, then the landed overlap and one section —
// what the question asks of it — and answers.
class OnDemandReader extends FakeModelCompletion {
  readonly called: string[] = [];

  override async complete(request: CompletionRequest) {
    const server = request.sessionTools;
    if (server !== undefined && request.jsonSchema?.name === 'change_impact') {
      const tool = (name: string): SessionToolDefinition => {
        const found = server.tools.find((one) => one.name === name);
        if (found === undefined) throw new Error(`no ${name}`);
        return found;
      };
      let offset: number | null = 0;
      const required: string[] = [];
      while (offset !== null) {
        const page = (await tool('evidence_index').handler({ offset }, context)) as {
          parts: { name: string; required: boolean }[];
          nextOffset: number | null;
        };
        required.push(...page.parts.filter((part) => part.required).map((part) => part.name));
        offset = page.nextOffset;
      }
      for (const name of required) {
        let at: number | null = 0;
        while (at !== null) {
          const page = (await tool('evidence_read').handler({ name, offset: at }, context)) as {
            nextOffset: number | null;
          };
          at = page.nextOffset;
        }
      }
      for (const [name, args] of [
        ['landed_overlap', {}],
        ['design_section', { path: 'accepted/solution_architect/r0.json', section: 'section' }],
      ] as const) {
        await tool(name).handler(args, context);
        this.called.push(name);
      }
    }
    return super.complete(request);
  }
}

describe('a change-impact judgement on the 19-part case (10.4)', () => {
  const routes = new Map([
    ['agent', { billed: false, tools: true, capabilities: { contextWindow: 400_000 } }],
  ]);
  let model: OnDemandReader;

  beforeEach(async () => {
    model = new OnDemandReader(routes);
    registerModelCompletion(model);
    registerModelUses(new FakeModelUses());
    registerAskLog(new FakeAskLog());
    configureAsk({ defaultModel: null, timeoutMs: 2000, captureContent: false });
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
  });
  afterEach(() => {
    resetModelCompletion();
    resetAskLog();
    resetFunctionalAreaStore();
  });

  it('runs in one execution, with no summaries, reading the overlap and one section on demand', async () => {
    model.reply(
      JSON.stringify({
        verdict: 'affects',
        reason: 'The landed commit changed the refund amount lines this design changes.',
        redo: 'detailed_design',
        note: 'Re-read src/refunds/amount.ts lines 12-13.',
      }),
    );
    const result = await judgeResult(nineteenParts(), { landedChanges: changes });
    expect(result.unsupported).toBeUndefined();
    expect(result.judgement).toMatchObject({
      changeRequestId: crId(1),
      verdict: 'affects',
      redo: 'detailed_design',
    });
    expect(model.requests.map((request) => request.jsonSchema?.name)).toEqual(['change_impact']);
    expect(model.called).toEqual(['landed_overlap', 'design_section']);
    const prompt = model.requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(prompt).toContain('landed_overlap');
    expect(prompt).toContain('optional evidence');
  });
});
