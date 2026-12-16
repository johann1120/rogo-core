// The reviews' run tools (model-step-tools 9.2–9.4): a consolidator's `panel_items` and
// `check_disposition`, a reviewer's `parts`, the final review's `phase_changes`, `seams` and
// `requirement_trace` — each tool over its owner, which the gate and the routes read too.

import { DEVELOPER_DELIVERY } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import { detailedDesignProtocol } from '../../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import { requirementTraceOf } from '../../../../src/change-requests/core/activities/requirement-proof.js';
import { deliveryContract } from '../../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { PanelRunContext } from '../../../../src/change-requests/core/domain/activity-panel.js';
import type { ReviewedDelivery } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import { findingPartsOf } from '../../../../src/change-requests/core/review-protocol/finding-target.js';
import {
  type PhaseChangeSummary,
  seamsOf,
} from '../../../../src/change-requests/core/scope/phase-changes-read.js';
import {
  type ConsolidateMode,
  consolidationOf,
  type PanelItem,
} from '../../../../src/change-requests/core/structured-contract/index.js';
import {
  judgeDisposition,
  panelItemsOf,
} from '../../../../src/change-requests/core/structured-contract/panel/disposition.js';
import {
  checkDispositionTool,
  panelItemsTool,
  partsTool,
  phaseChangesTool,
  requirementTraceTool,
  seamsTool,
} from '../../../../src/change-requests/features/agent-tools/reviews.js';

const CTX = {} as SessionToolContext;
const LIMIT = responseLimitOf(20_000);

// ── 9.2 the consolidator ────────────────────────────────────────────────────

const MODE: ConsolidateMode = {
  itemsOf: (payload) => (payload as { items: PanelItem[] }).items,
  renderMembers: () => '',
  reviseBy: 'consolidator',
  owes: 'blockers',
  leadBlock: 'panel-consolidate.md',
};

function member(key: string, items: PanelItem[], decision?: 'rejected') {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: key,
    family: 'anthropic',
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `s~${key}`,
    outputData: { shape: 'structured', items, ...(decision !== undefined && { decision }) },
  };
}

const BLOCKER: PanelItem = { id: 'f1', rank: 'blocker', text: 'The retry writes twice.' };
const MINOR: PanelItem = { id: 'f2', rank: 'minor', text: 'A name misleads.' };
const PANEL: PanelRunContext = {
  role: 'consolidator',
  members: [member('m1', [BLOCKER, MINOR]), member('m2', [MINOR], 'rejected')],
};

function consolidation() {
  const found = consolidationOf({ id: 'review@1', consolidate: MODE }, PANEL);
  if (found === undefined) throw new Error('expected a consolidation');
  return found;
}

describe('panel_items', () => {
  it('lists every member’s items with what the disposition owes each, as the rule owes them', async () => {
    const answer = await bindEntry(panelItemsTool, {
      panelItems: () => panelItemsOf(consolidation()),
      responseLimit: LIMIT,
    }).handler({}, CTX);
    expect(answer).toMatchObject({
      members: [
        {
          key: 'm1',
          rejected: false,
          items: [
            { id: 'f1', owed: true, owedBecause: expect.stringContaining('every blocker') },
            { id: 'f2', owed: false },
          ],
        },
        {
          key: 'm2',
          rejected: true,
          verdictEntryOwedOnApproval: true,
          items: [{ id: 'f2', owed: true, owedBecause: expect.stringContaining('m2 rejected') }],
        },
      ],
    });
  });

  it('refuses a page past the end', async () => {
    const handler = bindEntry(panelItemsTool, {
      panelItems: () => panelItemsOf(consolidation()),
      responseLimit: LIMIT,
    }).handler;
    await expect(handler({ page: '9' }, CTX)).rejects.toBeInstanceOf(ToolCallRefusedError);
  });
});

describe('check_disposition', () => {
  it('judges a disposition with the rule the submit holds it to (`judgeDisposition`)', () => {
    const consolidated = { payload: { items: [BLOCKER] }, rejected: false };
    const missing = judgeDisposition(consolidation(), consolidated, []);
    expect(missing.kind).toBe('judged');
    if (missing.kind !== 'judged') return;
    expect(missing.findings.map((f) => f.code)).toEqual(
      expect.arrayContaining(['disposition_entry_missing', 'disposition_rejection_unaccounted']),
    );
    const accounted = judgeDisposition(consolidation(), consolidated, [
      { member: 'm1', itemId: 'f1', outcome: 'kept', into: 'f1' },
      { member: 'm2', itemId: 'f2', outcome: 'dropped', reason: 'Not this change.' },
      { member: 'm2', outcome: 'dropped', reason: 'Its one item is out of scope.' },
    ]);
    expect(accounted).toMatchObject({ kind: 'judged', findings: [] });
    expect(judgeDisposition(consolidation(), consolidated, [{ member: 'm1' }]).kind).toBe('schema');
  });

  it('hands the whole candidate to the run’s dry run of the disposition', async () => {
    const seen: unknown[] = [];
    const answer = await bindEntry(checkDispositionTool, {
      checkDisposition: (candidate: Record<string, unknown>) => {
        seen.push(candidate);
        return Promise.resolve({ kind: 'judged', accounted: true });
      },
    }).handler({ candidate: { verdict: 'approve', disposition: [] } }, CTX);
    expect(answer).toEqual({ kind: 'judged', accounted: true });
    expect(seen).toEqual([{ verdict: 'approve', disposition: [] }]);
  });
});

// ── 9.3 a reviewer's finding targets ────────────────────────────────────────

const REVIEWED: ReviewedDelivery = {
  recordId: 'dd-1',
  activityType: 'detailed_design',
  payload: {
    summary: ['Retry the write under one key.'],
    narrative: '### Side effects\nThe write is retried.\n',
    files: [{ path: 'src/a.ts', change: 'modify' }],
    claims: [],
    verification: ['A spec retries the write.'],
  },
  adapter: detailedDesignProtocol,
};

describe('parts', () => {
  it('lists the targets the gate accepts and resolves a text as the gate does', async () => {
    const answer = (await bindEntry(partsTool, {
      findingParts: (text?: string) => findingPartsOf(REVIEWED, text),
      responseLimit: LIMIT,
    }).handler({ text: 'src/a.ts' }, CTX)) as Record<string, unknown>;
    expect(answer).toMatchObject({
      bound: true,
      reviewed: { recordId: 'dd-1', activityType: 'detailed_design' },
      resolved: { part: 'file src/a.ts', from: 'target' },
    });
    expect(answer['parts']).toEqual(expect.arrayContaining(['summary', 'file src/a.ts']));
  });

  it('says a run whose findings bind to no delivery needs no target', () => {
    expect(findingPartsOf(undefined, 'src/a.ts')).toMatchObject({ bound: false });
    expect(findingPartsOf(REVIEWED, 'nowhere/z.ts')).toMatchObject({
      resolved: { unknown: true, target: 'nowhere/z.ts', parts: [] },
    });
  });
});

// ── 9.4 the final review ────────────────────────────────────────────────────

function phase(n: number, files: [string, boolean?][]): PhaseChangeSummary {
  return {
    phaseId: `phase-${String(n)}`,
    phaseNumber: n,
    phaseName: `Phase ${String(n)}`,
    status: 'completed',
    from: `from-${String(n)}`,
    to: `to-${String(n)}`,
    files: files.map(([path, pipeline]) => ({
      path,
      op: 'M',
      additions: 2,
      deletions: 1,
      pipeline: pipeline === true,
    })),
  };
}

const PHASES = [
  phase(1, [['src/a.ts'], ['src/b.ts'], ['_rogo/change-requests/CR-1/plan.yaml', true]]),
  phase(2, [['src/a.ts'], ['src/c.ts'], ['_rogo/change-requests/CR-1/plan.yaml', true]]),
];

describe('seams', () => {
  it('names the files more than one phase changed, Rogo’s records left out', async () => {
    expect(seamsOf(PHASES)).toEqual([
      {
        path: 'src/a.ts',
        phases: [
          { phaseNumber: 1, op: 'M', additions: 2, deletions: 1 },
          { phaseNumber: 2, op: 'M', additions: 2, deletions: 1 },
        ],
      },
    ]);
    const answer = await bindEntry(seamsTool, {
      seams: () => Promise.resolve(seamsOf(PHASES)),
      responseLimit: LIMIT,
    }).handler({}, CTX);
    expect(answer).toMatchObject({ seams: [{ path: 'src/a.ts' }] });
  });
});

describe('phase_changes', () => {
  const diffs: [string, string][] = [];
  const handler = bindEntry(phaseChangesTool, {
    phaseChanges: () => Promise.resolve(PHASES),
    phaseFileDiff: (phaseId: string, path: string) => {
      diffs.push([phaseId, path]);
      return Promise.resolve({ diff: `diff --git a/${path} b/${path}\n+x\n`, truncated: false });
    },
    responseLimit: LIMIT,
  }).handler;

  it('lists every phase, one phase, and one file’s diff in a phase', async () => {
    expect(await handler({}, CTX)).toMatchObject({
      phases: [{ phaseNumber: 1 }, { phaseNumber: 2 }],
    });
    expect(await handler({ phase: 2 }, CTX)).toMatchObject({
      phaseNumber: 2,
      files: expect.arrayContaining([expect.objectContaining({ path: 'src/c.ts' })]),
    });
    expect(await handler({ phase: 2, path: './src/a.ts' }, CTX)).toMatchObject({
      phase: 2,
      path: 'src/a.ts',
      diff: expect.stringContaining('+x'),
    });
    expect(diffs).toEqual([['phase-2', 'src/a.ts']]);
  });

  it('refuses an unknown phase, a path with no phase and a path out of the repository', async () => {
    await expect(handler({ phase: 7 }, CTX)).rejects.toThrow(/no phase 7; the phases are 1, 2/u);
    await expect(handler({ path: 'src/a.ts' }, CTX)).rejects.toBeInstanceOf(ToolCallRefusedError);
    await expect(handler({ phase: 1, path: '../etc/passwd' }, CTX)).rejects.toBeInstanceOf(
      ToolCallRefusedError,
    );
  });
});

describe('requirement_trace', () => {
  const developer = deliveryContract({
    contractId: 'developer@1',
    side: 'doer',
    payloadSchema: z.unknown(),
    extension: DEVELOPER_DELIVERY,
  });
  function delivered(
    recordId: string,
    phaseId: string | null,
    proof: {
      findings: unknown[];
      items: { kind: 'part'; id: string; outcome: 'clear' | 'flagged'; codes?: string[] }[];
    } | null,
  ) {
    return {
      recordId,
      output: writeDoerDelivery(
        developer,
        {
          summary: 'Delivered',
          payload: { summary: ['One line'], fileChanges: [], steps: [] },
          extensions: { deferredSpecs: [] },
        },
        {
          identity: { recordId, levelId: 'developer', phaseId },
          upstream: [{ level: 'planner', recordId: 'plan-1' }],
          checks:
            proof === null
              ? []
              : [
                  {
                    checkId: 'code.requirement-specs',
                    describe: 'Named requirement specs',
                    mode: 'advisory' as const,
                    codes: [],
                    ...proof,
                  },
                ],
        },
      ) as Record<string, unknown>,
    };
  }

  it('traces every requirement per phase and the fix, the fix deciding, its missing spec blocking', async () => {
    const trace = requirementTraceOf(
      {
        phases: [
          {
            ...delivered('dev-1', 'phase-1', {
              findings: [],
              items: [{ kind: 'part', id: 'R1', outcome: 'clear' }],
            }),
            phaseId: 'phase-1',
          },
        ],
        fix: delivered('dev-fix', null, {
          findings: [
            {
              rule: 'requirement_spec_missing',
              source: 'detailed_design',
              missing: [{ requirementId: 'R2', path: 'test/r2.spec.ts' }],
            },
          ],
          items: [
            { kind: 'part', id: 'R2', outcome: 'flagged', codes: ['requirement_spec_missing'] },
          ],
        }),
      },
      'developer',
    );
    expect(trace.deciding).toBe('dev-fix');
    expect(trace.sources).toMatchObject([
      { recordId: 'dev-1', phaseId: 'phase-1', outcome: 'saved', items: [{ id: 'R1' }] },
      {
        recordId: 'dev-fix',
        phaseId: null,
        missing: [{ requirementId: 'R2', path: 'test/r2.spec.ts' }],
      },
    ]);
    expect(trace.block).toMatchObject({ kind: 'missing', missing: [{ requirementId: 'R2' }] });
    const answer = await bindEntry(requirementTraceTool, {
      requirementTrace: () => Promise.resolve(trace),
      responseLimit: LIMIT,
    }).handler({}, CTX);
    expect(answer).toMatchObject({ deciding: 'dev-fix' });
  });

  it('a delivery that saved no result reads as unread, never as clear', () => {
    const trace = requirementTraceOf(
      { phases: [{ ...delivered('dev-1', 'phase-1', null), phaseId: 'phase-1' }], fix: null },
      'developer',
    );
    expect(trace.sources).toMatchObject([{ recordId: 'dev-1', outcome: 'unread' }]);
    expect(trace.deciding).toBe('dev-1');
  });
});
