// In-session doer validation, the session's turns (formerly design-in-session-validation.e2e,
// "runs to completion, both sessions played as their scripts say"): a design run whose first
// submit is refused, whose second is accepted, which is then asked the one ready-for-review turn
// about both of its `must` obligations, answers it with a resubmission carrying `readyCheck` —
// and is sent nothing after. A reviewer's refused-then-accepted submit draws no follow-up at all.
//
// Played through the real host and the scripted headless runner, the ready-for-review turn the
// real one the solution design contract's capabilities give it. The refusal is the submit tool's:
// what the gate refuses for (a work-answered item citing existing code) is
// test/unit/governance/work-answered-obligations.spec.ts's.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Obligation } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type {
  IHeadlessAgentRunner,
  RunParams,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { createHeadlessHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { nullDesignReviewPayload } from '../../../src/change-requests/core/activities/design-review/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  listStructuredContracts,
  type ObtainInput,
  resetStructuredContracts,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  ScriptedHeadlessRunner,
  scriptPathOf,
} from '../../../src/models/infrastructure/agents/subscriptions/ScriptedHeadlessRunner.js';

const CR = 'cr-1';
const DOER = 'solution_architect';
const REVIEWER = 'design_review_l1';
const DOC_ID = 'check.e2e-validation';
const A = `${DOC_ID}#1`;
const B = `${DOC_ID}#2`;
const DESIGN = '_rogo/change-requests/CR-1-x/design.md';
const CODE_LINE = 'src/write.ts:1';

let dataDir: string;

beforeEach(async () => {
  resetStructuredContracts();
  registerActivityContracts();
  dataDir = await mkdtemp(path.join(tmpdir(), 'host-ready-check-'));
  for (const activity of [DOER, REVIEWER]) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
    await mkdir(path.dirname(scriptPathOf(dataDir, CR, activity)), { recursive: true });
  }
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

async function writeScript(activity: string, script: unknown): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
  await writeFile(scriptPathOf(dataDir, CR, activity), JSON.stringify(script), 'utf8');
}

// What the scripted runner wrote of each run it played, beside the script.
async function runOutcomes(activity: string): Promise<Record<string, unknown>[]> {
  const file = scriptPathOf(dataDir, CR, activity).replace(/\.json$/u, '.runs.ndjson');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
  const raw = (await readFile(file, 'utf8')).trim();
  return raw.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

function contractFor(activityType: string): StructuredContract {
  const found = listStructuredContracts().find((c) => c.activityType === activityType);
  if (found === undefined) throw new Error(`no contract serves ${activityType}`);
  return found;
}

const obligation = (id: string, text: string): Obligation => ({
  id,
  documentId: DOC_ID,
  n: Number(id.slice(id.lastIndexOf('#') + 1)),
  text,
  level: 'must',
  evidence: 'cite_file',
  digest: '00000000',
});

// The doer's gate context: its ledger, two `must` items answered in the work (its design).
const GATE_CONTEXT = {
  documents: {
    profile: null,
    pathExists: null,
    acceptedDecisionIds: [],
    ledger: {
      digest: '0000000000000000',
      obligations: [
        obligation(A, 'A failed write is retried once, with the queue settings’ count.'),
        obligation(B, 'A write path names its rollback.'),
      ],
    },
    written: [{ path: DESIGN }],
  },
};

const designPayload = (opts: { codeLineA?: boolean; readyCheck?: boolean }) => ({
  documentConformance: [
    {
      documentId: DOC_ID,
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: opts.codeLineA === true ? CODE_LINE : `${DESIGN}#goals` },
        { n: 2, status: 'holds', locator: `${DESIGN}#non-goals` },
      ],
    },
  ],
  ...(opts.readyCheck === true && {
    readyCheck: [
      { ref: A, outcome: 'confirmed', proof: `${DESIGN}#goals — Retry a failed write once` },
      { ref: B, outcome: 'confirmed', proof: `${DESIGN}#non-goals — Rollback is by revert` },
    ],
  }),
});

// A run as the model agent hands it to the host: one submit tool that refuses what its gate
// refuses (`refuse`) and keeps the last accepted payload, and the contract's own capabilities —
// so the host gives it the ready-for-review turn the registered contract takes.
function setup(
  activityType: string,
  fields: readonly string[],
  refuse: (input: Record<string, unknown>) => string | null,
) {
  const real = contractFor(activityType);
  const state: { submitted: unknown; rejections: unknown[] } = {
    submitted: undefined,
    rejections: [],
  };
  const tools: SessionToolServer = {
    serverName: real.serverName,
    tools: [
      {
        name: real.submitTool,
        description: 'submit',
        // Every top-level field a scripted payload carries, taken as is.
        inputSchema: Object.fromEntries(fields.map((field) => [field, z.unknown().optional()])),
        handler: (input) => {
          const reason = refuse(input);
          if (reason !== null) {
            state.rejections.push({ reason });
            return Promise.reject(new Error(reason));
          }
          state.submitted = input;
          return Promise.resolve({ accepted: true });
        },
      },
    ],
  };
  const contract = {
    serverName: real.serverName,
    submitTool: real.submitTool,
    ...(real.answersObligations !== undefined && { answersObligations: real.answersObligations }),
    ...(real.attestsObligations !== undefined && { attestsObligations: real.attestsObligations }),
  };
  const input = {
    spec: { contract, activityRole: activityType === DOER ? 'architect' : 'reviewer' },
    context: {
      activityType,
      activityRecordId: `rec-${activityType}`,
      stepParameters: { assuranceLevel: 1 },
      priorOutputs: {},
    },
    gateContext: activityType === DOER ? GATE_CONTEXT : {},
    outputSchema: '## Output schema',
    session: {
      sessionTools: tools,
      tools: [],
      allowedTools: [],
      disallowedTools: [],
      state: {
        submitted: () => state.submitted,
        rejections: () => state.rejections,
        draftPatch: () => ({}),
        hydrate: vi.fn(),
      },
    },
  } as unknown as ObtainInput;
  const scripted = new ScriptedHeadlessRunner({ dataDir });
  const runner: IHeadlessAgentRunner = {
    run: (params: RunParams) => scripted.run(params),
  };
  const baseParams: RunParams = {
    prompt: 'Design the change.',
    cwd: dataDir,
    model: 'claude-sonnet-5-5',
    authMode: 'subscription',
    decisionContext: {
      runKey: `rec-${activityType}`,
      activityRecordId: `rec-${activityType}`,
      activityType,
      phaseGoal: null,
      changeRequestId: CR,
      repositoryId: 'repo-1',
      customerId: null,
      clientId: null,
    },
  };
  const host = createHeadlessHost(runner, baseParams);
  return { input, host, state };
}

const DESIGN_FIELDS = Object.keys(designPayload({ readyCheck: true }));

// The doer's gate refuses a work-answered item that cites existing code.
const refuseCodeLine = (input: Record<string, unknown>): string | null =>
  JSON.stringify(input).includes(CODE_LINE)
    ? `These obligations are answered in your work: ${A} [must] cites "${CODE_LINE}"`
    : null;

describe('the headless host, a doer validated in its session', () => {
  it('refused, accepted, asked once if it is ready, resubmits with readyCheck — nothing after', async () => {
    await writeScript(DOER, {
      turns: [
        {
          calls: [
            {
              tool: 'submit_design',
              input: designPayload({ codeLineA: true }),
              expect: { refusedContaining: [`${A} [must]`, `cites "${CODE_LINE}"`] },
            },
            { tool: 'submit_design', input: designPayload({}), expect: 'accepted' },
          ],
          expectFollowUp: ['Are you ready to be reviewed on this?', A, B],
          text: 'Submitted the design.',
        },
        {
          calls: [{ tool: 'submit_design', input: designPayload({ readyCheck: true }) }],
          text: 'Both hold as cited.',
        },
      ],
    });
    expect(contractFor(DOER).submitTool).toBe('submit_design');
    const { input, host, state } = setup(DOER, DESIGN_FIELDS, refuseCodeLine);

    const submission = await host.obtainSubmission(input);

    // The resubmission is what is delivered: it carries the ready turn's answer.
    expect(submission.payload).toEqual(designPayload({ readyCheck: true }));
    expect(state.rejections).toHaveLength(1);
    // Two turns, one follow-up — the ready turn — and the run ended after the second.
    expect(host.lastRun().numTurns).toBe(2);
    expect(host.lastRun().followUps).toBe(1);
    // Three submits: the refused code-line one, the accepted one, the readyCheck resubmission.
    expect(submission.submits).toMatchObject({ attempts: 3, rejected: 1 });
    expect(await runOutcomes(DOER)).toEqual([
      expect.objectContaining({ ok: true, turns: 2, followUps: 1 }),
    ]);
  });

  it('the ready turn is the one follow-up sent, and it names both `must` items', async () => {
    await writeScript(DOER, {
      turns: [
        {
          calls: [{ tool: 'submit_design', input: designPayload({}) }],
          expectFollowUp: ['Are you ready to be reviewed on this?', `\`${A}\``, `\`${B}\``],
        },
        { calls: [{ tool: 'submit_design', input: designPayload({ readyCheck: true }) }] },
      ],
    });
    const { input, host } = setup(DOER, DESIGN_FIELDS, () => null);
    await host.obtainSubmission(input);
    expect(host.lastRun().followUps).toBe(1);
  });
});

// The canned minimal review, its attestations of the design's two items — with their reasons, or
// without (the confirm the attestation rule refuses).
const reviewPayload = (reasons: boolean) => ({
  ...nullDesignReviewPayload('minimal', { revisionId: 1, mustAnswerQuestionIds: [] }),
  upstreamConformance: [A, B].map((obligationId) => ({
    activityType: DOER,
    obligationId,
    documentId: DOC_ID,
    assessment: 'confirmed',
    locator: `${DESIGN}#goals`,
    ...(reasons && { reason: 'Goals states it.' }),
  })),
});

describe('the headless host, a reviewer refused then accepted', () => {
  it('draws no follow-up: one turn, the refusal and the accepted submit', async () => {
    await writeScript(REVIEWER, {
      turns: [
        {
          calls: [
            {
              tool: contractFor(REVIEWER).submitTool,
              input: reviewPayload(false),
              expect: { refusedContaining: ['but gives no reason'] },
            },
            { tool: contractFor(REVIEWER).submitTool, input: reviewPayload(true) },
          ],
          text: 'Approved.',
        },
      ],
    });
    const { input, host } = setup(REVIEWER, Object.keys(reviewPayload(true)), (payload) =>
      JSON.stringify(payload).includes('"reason"')
        ? null
        : `${A} is confirmed but gives no reason. A confirm says what you checked`,
    );
    const submission = await host.obtainSubmission(input);
    expect(submission.payload).toEqual(reviewPayload(true));
    expect(host.lastRun().numTurns).toBe(1);
    expect(host.lastRun().followUps ?? 0).toBe(0);
    expect(await runOutcomes(REVIEWER)).toEqual([
      expect.objectContaining({ ok: true, turns: 1, followUps: 0 }),
    ]);
  });
});
