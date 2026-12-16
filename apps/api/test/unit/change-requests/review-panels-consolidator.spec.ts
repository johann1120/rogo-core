// A panel's consolidator run (_plans/review-panels.md 3.4, 3.5), through the one engine with
// fakes at the port boundaries and a small local contract that declares a consolidate mode — so
// what is under test is the engine's and the submit gate's promises, not one review's rules:
//
//   - the consolidator's submit advertises `disposition` (the host SDK strips any key its tool
//     does not), the gate splits it off before the payload is read, judges it by its own schema
//     and then by the disposition rule after the contract's own gate, and a refusal is a gate
//     rejection the model repairs in the same session, audited like any other;
//   - an accepted disposition lands on `outputData.panel.disposition`, and a restart re-judges it
//     from the draft;
//   - a run with no panel is exactly what it was: tool shape, output-schema section and output.
//
// No review contract consolidates any more (mvp-rework 09: a review runs one reviewer); the real
// contracts' consolidator tool shape is held by design-panel-prompt.spec.ts on the two designs.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type {
  ActivityHost,
  ConsolidateMode,
  DispositionEntry,
  DispositionFindingEntry,
  EngineRunContext,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  composeContractSession,
  createEngine,
  createNullHost,
  DraftState,
  outputSchemaSection,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// ── A small contract with a consolidate mode ─────────────────────────────────

const findingSchema = z.object({
  id: z.string().min(1),
  rank: z.enum(['blocker', 'major', 'minor', 'note']),
  text: z.string().min(1),
});
const schema = z.object({
  verdict: z.enum(['approve', 'revise']),
  findings: z.array(findingSchema),
  note: z.string().min(1),
});
type Payload = z.infer<typeof schema>;
interface GateCtx {
  forbiddenNote: string;
}

const SERVER = 'rogo_panel_test';
const SUBMIT = 'submit_panel_test';
const CONTRACT_ID = 'panel_test@1';
const SUBMIT_DESCRIPTION = 'Submit the verdict.';

const consolidate: ConsolidateMode = {
  itemsOf: (payload) => schema.parse(payload).findings.map((f) => ({ ...f })),
  renderMembers: (members) =>
    members
      .map((m) => `### ${m.key} (${m.family ?? 'family unknown'})\n${JSON.stringify(m.payload)}`)
      .join('\n\n'),
  reviseBy: 'panel',
  owes: 'blockers',
  leadBlock: 'panel-consolidate.md',
};

// With the consolidate mode by default; `null` for a contract that declares none.
function contract(
  over: Partial<StructuredContract<Payload, GateCtx>> = {},
  mode: ConsolidateMode | null = consolidate,
): StructuredContract<Payload, GateCtx> {
  return {
    id: CONTRACT_ID,
    activityType: 'panel_test',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema,
    buildTools: (input) => {
      const state = new DraftState<Payload>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: SUBMIT },
              description: SUBMIT_DESCRIPTION,
              inputSchemaShape: schema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve({ forbiddenNote: 'forbidden' }),
    gate: (payload, ctx) => (payload.note === ctx.forbiddenNote ? 'note is forbidden' : null),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'approve', findings: [], note: 'canned' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `verdict ${payload.verdict}`,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
      decision: payload.verdict === 'approve' ? 'approved' : 'rejected',
      comments: payload.note,
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT), 'Read'],
    disallowedTools: ['Write', 'Edit'],
    ...(mode !== null && { consolidate: mode }),
    ...over,
  };
}

// ── The panel ────────────────────────────────────────────────────────────────

function member(key: string, payload: Payload, family = 'anthropic'): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: `Reviewer ${key}`,
    family,
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `step-1~${key}/cycle-1`,
    outputData: {
      shape: 'structured',
      contractId: CONTRACT_ID,
      decision: payload.verdict === 'approve' ? 'approved' : 'rejected',
      structuredVerdict: payload,
    },
  };
}

// m1 rejects on a blocker and a minor point; m2 approves with a note and a blocker of its own.
const M1: Payload = {
  verdict: 'revise',
  findings: [
    { id: 'f1', rank: 'blocker', text: 'The retry loop never ends.' },
    { id: 'f2', rank: 'minor', text: 'Rename the counter.' },
  ],
  note: 'Unbounded retry.',
};
const M2: Payload = {
  verdict: 'approve',
  findings: [
    { id: 'f1', rank: 'note', text: 'The flag reads well.' },
    { id: 'f2', rank: 'blocker', text: 'The null invoice is not handled.' },
  ],
  note: 'Fine.',
};

const PANEL: PanelRunContext = {
  role: 'consolidator',
  members: [member('m1', M1), member('m2', M2, 'openai')],
};

// The consolidated payload: rejects on the retry loop (its c1, a blocker) and a minor naming
// point (its c2).
const CONSOLIDATED: Payload = {
  verdict: 'revise',
  findings: [
    { id: 'c1', rank: 'blocker', text: 'The retry loop never ends.' },
    { id: 'c2', rank: 'minor', text: 'Rename the counter.' },
  ],
  note: 'Unbounded retry.',
};

// A disposition that accounts for every item the rule asks about.
const ACCOUNTED: DispositionFindingEntry[] = [
  { member: 'm1', itemId: 'f1', outcome: 'kept', into: 'c1' },
  { member: 'm1', itemId: 'f2', outcome: 'kept', into: 'c2' },
  {
    member: 'm2',
    itemId: 'f2',
    outcome: 'dropped',
    reason: 'Handled: src/pay.ts:40 returns early on a null invoice.',
  },
];

// ── Harness ──────────────────────────────────────────────────────────────────

const RECORD = 'record-c';

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let comments: TestStepComments;
let audit: FakeAuditEmitter;

function seedRecord(outputData: Record<string, unknown> | null = null): void {
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'panel_test',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

// A consolidator's context by default; `null` for a single run, or a member's place.
function context(
  over: Partial<EngineRunContext> = {},
  panel: PanelRunContext | null = PANEL,
): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'panel_test',
    crNumber: 7,
    crSlug: 'panel',
    crTitle: 'Panel',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-panel',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-10',
    agentId: 'agent-c',
    ...(panel !== null && { panel }),
    ...over,
  };
}

function engine() {
  return createEngine({ persister, comments, audit });
}

function persisted(): Record<string, unknown> {
  const row = store.activityRecords.get(RECORD);
  if (row?.outputData === null || row?.outputData === undefined) throw new Error('no outputData');
  return row.outputData;
}

const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    /* no viewer */
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner on a headless run')),
};

// What a host SDK hands the handler: the call with every key its tool does not advertise
// stripped (`z.object(shape)` parses in strip mode, as the MCP and Claude SDKs do).
async function callAsHost(
  tool: SessionToolDefinition,
  call: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await tool.handler(z.object(tool.inputSchema).parse(call), TOOL_CTX);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

// A headless-like host: makes the given submit calls in one session, in order, through the
// composed submit tool, and hands over what the draft recorded.
function scriptedSession(
  calls: Record<string, unknown>[],
): ActivityHost & { results: ({ ok: true } | { ok: false; error: string })[]; asked: number } {
  const host = {
    results: [] as ({ ok: true } | { ok: false; error: string })[],
    asked: 0,
    async obtainSubmission({ session, spec }: Parameters<ActivityHost['obtainSubmission']>[0]) {
      host.asked += 1;
      const tool = session.sessionTools.tools.find((t) => t.name === spec.contract.submitTool);
      if (tool === undefined) throw new Error('no submit tool');
      for (const call of calls) host.results.push(await callAsHost(tool, call));
      return { payload: session.state.submitted(), degraded: false };
    },
  };
  return host;
}

function errorOf(result: { ok: true } | { ok: false; error: string } | undefined): string {
  if (result === undefined || result.ok) throw new Error('expected a refusal');
  return result.error;
}

beforeEach(() => {
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  comments = new TestStepComments(store);
  audit = new FakeAuditEmitter();
  registerDecisionMemory(new FakeDecisionMemory());
  registerPriorOutputReader(new FakePriorOutputReader());
  seedRecord();
});

afterEach(() => {
  resetDecisionMemory();
  resetPriorOutputReader();
});

const spec = () => ({ contract: contract(), activityRole: 'reviewer' });

// ── The rule, through a session ──────────────────────────────────────────────

describe("a consolidator's disposition, at submit", () => {
  it('a member blocker dropped without a reason is refused — and repaired in the same session', async () => {
    const unreasoned = ACCOUNTED.map((entry) =>
      entry.member === 'm2' ? { member: 'm2', itemId: 'f2', outcome: 'dropped' } : entry,
    );
    const host = scriptedSession([
      { ...CONSOLIDATED, disposition: unreasoned },
      { ...CONSOLIDATED, disposition: ACCOUNTED },
    ]);
    const outcome = await engine().runActivity(spec(), host, context());

    expect(errorOf(host.results[0])).toContain(
      'disposition[2]: m2/f2 is dropped with no reason — say why it does not stand.',
    );
    expect(host.results[1]).toEqual({ ok: true });
    expect(outcome.delivered).toBe(true);
    // A gate rejection, audited like any other.
    const rejected = audit.ofType('submit.rejected');
    expect(rejected.map((e) => [e.payload.kind, e.payload.layer, e.payload.attempt])).toEqual([
      ['gate', 'engine', 1],
    ]);
    expect(rejected[0]?.payload.reason).toContain('m2/f2 is dropped with no reason');
    // The disposition rule's code, on the event and on the draft's record (design-review-convergence 1.1).
    expect(rejected[0]?.payload.codes).toEqual(['disposition_reason_missing']);
    expect(persisted()['rejections']).toEqual([
      { kind: 'gate', issues: [], codes: ['disposition_reason_missing'] },
    ]);
    expect(audit.ofType('gate.decided').map((e) => e.payload.decision)).toEqual(['allow']);
  });

  it('a blocker marked kept with no such output item is refused', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: ACCOUNTED.map((e) =>
          e.member === 'm1' && e.itemId === 'f1' ? { ...e, into: 'c9' } : e,
        ),
      },
    ]);
    const outcome = await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toContain(
      "disposition[0]: m1/f1 is kept into 'c9', which is not an item of your output (your items are 'c1', 'c2').",
    );
    expect(outcome.delivered).toBe(false);
  });

  it('a blocker marked kept with no such output item is refused — and repaired in the same session', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: ACCOUNTED.map((e) =>
          e.member === 'm1' && e.itemId === 'f1' ? { ...e, into: 'c9' } : e,
        ),
      },
      { ...CONSOLIDATED, disposition: ACCOUNTED },
    ]);
    const outcome = await engine().runActivity(spec(), host, context());

    expect(errorOf(host.results[0])).toContain("m1/f1 is kept into 'c9'");
    expect(host.results[1]).toEqual({ ok: true });
    expect(host.asked).toBe(1);
    expect(outcome.delivered && outcome.output['panel']).toEqual({
      role: 'consolidator',
      disposition: ACCOUNTED,
    });
    const rejected = audit.ofType('submit.rejected');
    expect(rejected.map((e) => [e.payload.kind, e.payload.layer, e.payload.attempt])).toEqual([
      ['gate', 'engine', 1],
    ]);
    expect(audit.ofType('gate.decided').map((e) => e.payload.decision)).toEqual(['allow']);
  });

  it('a blocker kept or merged with no `into` is refused', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: [{ member: 'm1', itemId: 'f1', outcome: 'merged' }, ...ACCOUNTED.slice(1)],
      },
    ]);
    await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toContain("m1/f1 is merged but names no 'into'");
  });

  it('a blocker merged into a minor item is refused — a downgrade is a drop', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: ACCOUNTED.map((e) =>
          e.member === 'm1' && e.itemId === 'f1' ? { ...e, outcome: 'merged', into: 'c2' } : e,
        ),
      },
    ]);
    await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toContain(
      "disposition[0]: m1/f1 is a blocker and your 'c2' is minor: a blocker kept or merged must land on a blocker.",
    );
  });

  it('a blocker merged into a minor item is refused — and repaired in the same session', async () => {
    // The repair says what the downgrade was: a drop, with its reason.
    const repaired: DispositionEntry[] = [
      { member: 'm1', itemId: 'f1', outcome: 'dropped', reason: 'MAX_RETRIES bounds the loop.' },
      ...ACCOUNTED.slice(1),
    ];
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: ACCOUNTED.map((e) =>
          e.member === 'm1' && e.itemId === 'f1' ? { ...e, outcome: 'merged', into: 'c2' } : e,
        ),
      },
      { ...CONSOLIDATED, disposition: repaired },
    ]);
    const outcome = await engine().runActivity(spec(), host, context());

    expect(errorOf(host.results[0])).toContain("m1/f1 is a blocker and your 'c2' is minor");
    expect(host.results[1]).toEqual({ ok: true });
    expect(outcome.delivered && outcome.output['panel']).toEqual({
      role: 'consolidator',
      disposition: repaired,
    });
    expect(audit.ofType('submit.rejected').map((e) => e.payload.kind)).toEqual(['gate']);
    expect(audit.ofType('gate.decided').map((e) => e.payload.decision)).toEqual(['allow']);
  });

  it('every blocker, and every item of a rejecting member, needs an entry', async () => {
    const host = scriptedSession([{ ...CONSOLIDATED, disposition: [] }]);
    await engine().runActivity(spec(), host, context());
    const error = errorOf(host.results[0]);
    expect(error).toContain(
      'm1/f1 (blocker): no entry — every blocker must be kept, merged or dropped with a reason.',
    );
    expect(error).toContain(
      'm1/f2 (minor): no entry — m1 rejected, so every item it raised needs an entry.',
    );
    expect(error).toContain('m2/f2 (blocker): no entry');
    // m2 approved: its note owes nothing.
    expect(error).not.toContain('m2/f1');
    // Three problems, one rule: the code is recorded once.
    expect(audit.ofType('submit.rejected')[0]?.payload.codes).toEqual([
      'disposition_entry_missing',
    ]);
  });

  it('a call with no disposition at all reads as none given', async () => {
    const host = scriptedSession([{ ...CONSOLIDATED }]);
    await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toContain('m1/f1 (blocker): no entry');
  });

  it('approving over a rejection with no member-level reason is refused; with one it passes', async () => {
    const approving: Payload = { verdict: 'approve', findings: [], note: 'Ship it.' };
    const items: DispositionEntry[] = [
      { member: 'm1', itemId: 'f1', outcome: 'dropped', reason: 'Bounded by MAX_RETRIES.' },
      { member: 'm1', itemId: 'f2', outcome: 'dropped', reason: 'A preference.' },
      { member: 'm2', itemId: 'f2', outcome: 'dropped', reason: 'Handled at src/pay.ts:40.' },
    ];
    const host = scriptedSession([
      { ...approving, disposition: items },
      {
        ...approving,
        disposition: [
          ...items,
          { member: 'm1', outcome: 'dropped', reason: 'Its only blocker is handled.' },
        ],
      },
    ]);
    const outcome = await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toContain(
      'm1 rejected and your verdict approves: add a member-level entry {"member": "m1", "outcome": "dropped", "reason": "…"}',
    );
    expect(host.results[1]).toEqual({ ok: true });
    expect(outcome.delivered && outcome.output.decision).toBe('approved');
  });

  it('a member-level entry can only drop, and only with a reason', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: [
          ...ACCOUNTED,
          { member: 'm1', outcome: 'kept', into: 'c1' },
          { member: 'm2', outcome: 'dropped' },
        ],
      },
    ]);
    await engine().runActivity(spec(), host, context());
    const error = errorOf(host.results[0]);
    expect(error).toContain(
      "disposition[3]: an entry with no itemId is about m1's verdict itself and can only be 'dropped'",
    );
    expect(error).toContain("disposition[4]: m2's verdict is dropped with no reason");
  });

  it('a reasoned override passes', async () => {
    // The consolidator drops m1's blocker and m2's, with reasons, and approves over m1.
    const approving: Payload = {
      verdict: 'approve',
      findings: [{ id: 'c1', rank: 'minor', text: 'Rename the counter.' }],
      note: 'Ship it.',
    };
    const disposition: DispositionEntry[] = [
      { member: 'm1', itemId: 'f1', outcome: 'dropped', reason: 'MAX_RETRIES bounds it.' },
      { member: 'm1', itemId: 'f2', outcome: 'merged', into: 'c1' },
      { member: 'm2', itemId: 'f2', outcome: 'dropped', reason: 'Handled at src/pay.ts:40.' },
      { member: 'm1', outcome: 'dropped', reason: 'Its one blocker does not hold.' },
    ];
    const host = scriptedSession([{ ...approving, disposition }]);
    const outcome = await engine().runActivity(spec(), host, context());
    expect(host.results).toEqual([{ ok: true }]);
    expect(outcome.delivered).toBe(true);
  });

  it('unknown members and items, and duplicates, are refused', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: [
          ...ACCOUNTED,
          { member: 'm9', itemId: 'f1', outcome: 'dropped', reason: 'x' },
          { member: 'm2', itemId: 'f7', outcome: 'dropped', reason: 'x' },
          { member: 'm1', itemId: 'f1', outcome: 'kept', into: 'c1' },
          { member: 'm2', outcome: 'dropped', reason: 'x' },
          { member: 'm2', outcome: 'dropped', reason: 'y' },
        ],
      },
    ]);
    await engine().runActivity(spec(), host, context());
    const error = errorOf(host.results[0]);
    expect(error).toContain(
      "disposition[3]: there is no member 'm9' (the members are 'm1', 'm2').",
    );
    expect(error).toContain("disposition[4]: m2 raised no item 'f7' (its items are 'f1', 'f2').");
    expect(error).toContain(
      'disposition[5]: m1/f1 already has an entry (disposition[0]); give each item one.',
    );
    expect(error).toContain(
      "disposition[7]: m2's verdict already has an entry (disposition[6]); give it one.",
    );
  });

  it('a disposition of the wrong shape is a schema refusal naming its field', async () => {
    const host = scriptedSession([
      {
        ...CONSOLIDATED,
        disposition: [{ member: 'm1', itemId: 'f1', outcome: 'ignored' }],
      },
    ]);
    await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toMatch(
      /^submit_panel_test schema invalid — disposition\.0\.outcome:/,
    );
    expect(audit.ofType('submit.rejected')[0]?.payload).toMatchObject({
      kind: 'schema',
      issues: [{ path: 'disposition.0.outcome', code: 'invalid_value' }],
    });
  });

  it('a disposition sent as a JSON string is read like any payload field', async () => {
    const host = scriptedSession([{ ...CONSOLIDATED, disposition: JSON.stringify(ACCOUNTED) }]);
    const outcome = await engine().runActivity(spec(), host, context());
    expect(host.results).toEqual([{ ok: true }]);
    expect(outcome.delivered && outcome.output['panel']).toEqual({
      role: 'consolidator',
      disposition: ACCOUNTED,
    });
  });

  it('a consolidated output that breaks a contract rule is refused as any run’s would be', async () => {
    const host = scriptedSession([
      { ...CONSOLIDATED, note: 'forbidden', disposition: ACCOUNTED },
      { ...CONSOLIDATED, verdict: 'maybe', disposition: ACCOUNTED },
    ]);
    const outcome = await engine().runActivity(spec(), host, context());
    expect(errorOf(host.results[0])).toBe('note is forbidden');
    expect(errorOf(host.results[1])).toMatch(/^submit_panel_test schema invalid — verdict:/);
    expect(outcome.delivered).toBe(false);
  });
});

// ── What is kept ─────────────────────────────────────────────────────────────

describe("a consolidator's delivery", () => {
  it('lands its disposition on outputData.panel.disposition', async () => {
    const outcome = await engine().runActivity(
      spec(),
      scriptedSession([{ ...CONSOLIDATED, disposition: ACCOUNTED }]),
      context(),
    );
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output['panel']).toEqual({ role: 'consolidator', disposition: ACCOUNTED });
    // The record, as `mergeOutputData` leaves it and as `closeRecord` replaces it with.
    expect(persisted()['panel']).toEqual({ role: 'consolidator', disposition: ACCOUNTED });
    // The payload is the contract's: the disposition never entered it.
    expect(outcome.output.payload).toEqual(CONSOLIDATED);
    expect(outcome.output['structuredVerdict']).toEqual(CONSOLIDATED);
  });

  it('keeps it on the draft beside the submission', async () => {
    const host = scriptedSession([{ ...CONSOLIDATED, disposition: ACCOUNTED }]);
    await engine().runActivity(spec(), host, context());
    expect(persisted()['submitted']).toEqual(CONSOLIDATED);
    expect(persisted()['panelDisposition']).toEqual(ACCOUNTED);
  });

  it('after a restart, re-judges the disposition the draft kept — and refuses a bad one', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(CONSOLIDATED);
    draft.recordPanelDisposition(ACCOUNTED.slice(0, 2));
    seedRecord(draft.draftPatch());
    const host = scriptedSession([]);

    const outcome = await engine().runActivity(spec(), host, context());

    expect(host.asked).toBe(0);
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.reason).toBe('invalid');
    expect(outcome.reason === 'invalid' && outcome.cause).toBe('gate');
    expect(outcome.message).toContain(
      "panel_test@1: the consolidator's disposition fails its rule —",
    );
    expect(outcome.message).toContain('m2/f2 (blocker): no entry');
    expect(
      audit.ofType('gate.decided').map((e) => [e.payload.decision, e.payload.denyKind]),
    ).toEqual([['deny', 'gate']]);
  });

  it('after a restart, delivers the disposition the draft kept when it holds', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(CONSOLIDATED);
    draft.recordPanelDisposition(ACCOUNTED);
    seedRecord(draft.draftPatch());
    const host = scriptedSession([]);

    const outcome = await engine().runActivity(spec(), host, context());

    expect(host.asked).toBe(0);
    expect(outcome.delivered && outcome.output['panel']).toEqual({
      role: 'consolidator',
      disposition: ACCOUNTED,
    });
  });

  it('after a restart, a kept disposition of the wrong shape is a schema refusal', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(CONSOLIDATED);
    draft.recordPanelDisposition([{ member: 'm1', outcome: 'lost' }]);
    seedRecord(draft.draftPatch());

    const outcome = await engine().runActivity(spec(), scriptedSession([]), context());

    if (outcome.delivered) throw new Error('expected a refusal');
    expect(outcome.reason === 'invalid' && outcome.cause).toBe('schema');
    expect(outcome.message).toContain(
      "the consolidator's disposition fails its schema — disposition.0.outcome:",
    );
  });

  it('a canned (Null) consolidator drops what the rule asks about, saying so, and delivers', async () => {
    const outcome = await engine().runActivity(spec(), createNullHost('minimal'), context());
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    const panel = outcome.output['panel'] as { disposition: DispositionFindingEntry[] };
    // The canned payload approves: every owed item and m1's rejection are dropped, with a reason.
    expect(panel.disposition.map((e) => [e.member, e.itemId ?? null, e.outcome])).toEqual([
      ['m1', 'f1', 'dropped'],
      ['m1', 'f2', 'dropped'],
      ['m1', null, 'dropped'],
      ['m2', 'f2', 'dropped'],
    ]);
    expect(panel.disposition.every((e) => (e.reason ?? '').includes('no model ran'))).toBe(true);
  });

  it('a consolidator on a contract with no consolidate mode is refused before anything runs', async () => {
    const host = scriptedSession([]);
    await expect(
      engine().runActivity(
        { contract: contract({}, null), activityRole: 'reviewer' },
        host,
        context(),
      ),
    ).rejects.toThrow(/declares no consolidate mode/);
    expect(host.asked).toBe(0);
  });
});

// ── DraftState ───────────────────────────────────────────────────────────────

describe('DraftState and the disposition', () => {
  it('round-trips it through the persisted draft, and a new hydrate clears it', () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(CONSOLIDATED);
    draft.recordPanelDisposition(ACCOUNTED);
    const restored = new DraftState<Payload>(CONTRACT_ID);
    restored.hydrate(draft.draftPatch());
    expect(restored.panelDisposition()).toEqual(ACCOUNTED);
    restored.hydrate(new DraftState<Payload>(CONTRACT_ID).draftPatch());
    expect(restored.panelDisposition()).toBeUndefined();
  });

  it('writes no disposition key for a run that recorded none', () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(CONSOLIDATED);
    expect(Object.keys(draft.draftPatch())).not.toContain('panelDisposition');
  });
});

// ── A single run is what it was ──────────────────────────────────────────────

// Exactly what the MCP SDK publishes in `tools/list` for a raw shape, as
// review-panels-contract-baseline.spec.ts reads it.
function published(shape: z.ZodRawShape): { properties?: Record<string, unknown> } {
  return z4mini.toJSONSchema(z.object(shape), { target: 'draft-7', io: 'input' });
}

async function submitToolOf(panel: PanelRunContext | null) {
  const prepared = await engine().prepare(spec(), createNullHost('minimal'), context({}, panel));
  const tool = prepared.session.sessionTools.tools.find((t) => t.name === SUBMIT);
  if (tool === undefined) throw new Error('no submit tool');
  return { prepared, tool };
}

describe('a run with no panel', () => {
  it('keeps its submit tool, output-schema section and output exactly as they were', async () => {
    const { prepared, tool } = await submitToolOf(null);
    const own = contract().buildTools({
      worktreePath: '/w',
      crDocsDir: '/w/_rogo/change-requests/CR-7-panel',
      activityRecordId: RECORD,
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister,
      priorOutputs: {},
    }).sessionTools.tools[0];
    expect(tool.description).toBe(SUBMIT_DESCRIPTION);
    expect(published(tool.inputSchema)).toEqual(published(own?.inputSchema ?? {}));
    expect(Object.keys(published(tool.inputSchema).properties ?? {})).toEqual([
      'verdict',
      'findings',
      'note',
    ]);
    expect(prepared.outputSchema).toBe(outputSchemaSection(contract()));
    expect(prepared.outputSchema).not.toContain('disposition');
    expect(prepared.consolidation).toBeUndefined();
  });

  it('ignores a disposition a single run sends, and delivers no `panel`', async () => {
    const host = scriptedSession([{ ...CONSOLIDATED, disposition: [] }]);
    const outcome = await engine().runActivity(spec(), host, context({}, null));
    expect(host.results).toEqual([{ ok: true }]);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output['panel']).toBeUndefined();
    expect(persisted()['panel']).toBeUndefined();
    expect(persisted()['panelDisposition']).toBeUndefined();
  });

  it("a member's run is a single run's too: no disposition, no rule", async () => {
    const { prepared, tool } = await submitToolOf({ role: 'member', key: 'm1' });
    expect(Object.keys(published(tool.inputSchema).properties ?? {})).not.toContain('disposition');
    expect(prepared.outputSchema).toBe(outputSchemaSection(contract()));
  });
});

describe("the consolidator's submit tool and output-schema section", () => {
  it('advertise `disposition` beside the payload, and nothing else changes', async () => {
    const single = await submitToolOf(null);
    const { prepared, tool } = await submitToolOf(PANEL);

    const consolidatorProps = published(tool.inputSchema).properties ?? {};
    const singleProps = published(single.tool.inputSchema).properties ?? {};
    expect(Object.keys(consolidatorProps)).toEqual([...Object.keys(singleProps), 'disposition']);
    const { disposition, ...rest } = consolidatorProps;
    expect(rest).toEqual(singleProps);
    expect(disposition).toMatchObject({ type: 'array' });
    expect(tool.description.startsWith(SUBMIT_DESCRIPTION)).toBe(true);
    expect(tool.description).toContain('`disposition`');

    const json = JSON.parse(
      prepared.outputSchema.slice(
        prepared.outputSchema.indexOf('```json') + 7,
        prepared.outputSchema.lastIndexOf('```'),
      ),
    ) as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(json.properties)).toEqual(['verdict', 'findings', 'note', 'disposition']);
    expect(json.required ?? []).not.toContain('disposition');
    expect(prepared.consolidation?.members.map((m) => [m.key, m.rejected])).toEqual([
      ['m1', true],
      ['m2', false],
    ]);
  });

  it('a contract whose state keeps no disposition cannot consolidate', () => {
    const own = contract();
    const plain = {
      ...own,
      buildTools: (input: Parameters<typeof own.buildTools>[0]) => {
        const config = own.buildTools(input);
        return {
          ...config,
          state: {
            submitted: () => config.state.submitted(),
            toolCalls: () => config.state.toolCalls(),
            recordToolCall: (t: string, i: Record<string, unknown>) => {
              config.state.recordToolCall(t, i);
            },
            hydrate: (o: Record<string, unknown> | null) => {
              config.state.hydrate(o);
            },
            draftPatch: () => config.state.draftPatch(),
            recordRejection: (r: Parameters<typeof config.state.recordRejection>[0]) => {
              config.state.recordRejection(r);
            },
            rejections: () => config.state.rejections(),
          },
        };
      },
    };
    expect(() =>
      composeContractSession({
        contract: plain,
        activityRecordId: RECORD,
        worktreePath: '/w',
        crDocsDir: '/w/_rogo/change-requests/CR-7-panel',
        changeRequestId: 'cr-1',
        phaseId: null,
        planPhaseId: null,
        priorOutputs: {},
        gateContext: { forbiddenNote: 'forbidden' },
        persister,
        renderContext: {
          crNumber: 7,
          crSlug: 'panel',
          crTitle: 'Panel',
          degraded: false,
          today: '',
        },
        consolidation: { members: [], itemsOf: () => [] },
      }),
    ).toThrow(/cannot run as a panel's consolidator/);
  });
});

// A run of the local contract with its dry run mounted: the prepared session's two tools.
async function both(panel: PanelRunContext | null, over: Partial<EngineRunContext> = {}) {
  const prepared = await createEngine({
    persister,
    comments,
    audit,
    ...specRunTools(),
  }).prepare(
    { contract: { ...contract(), stepTools: ['check_submission'] }, activityRole: 'reviewer' },
    createNullHost('minimal'),
    context(over, panel),
  );
  const tool = (name: string) => {
    const found = prepared.session.sessionTools.tools.find((t) => t.name === name);
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  };
  return { prepared, check: tool('check_submission'), submit: tool(SUBMIT) };
}

// model-step-tools 3.1: `check_submission` is the run's own dry run — the same findings as the
// submit, in the same session, nothing saved.
describe('check_submission, beside the submit', () => {
  it('is mounted on the contract’s own server, auto-allowed', async () => {
    const { prepared } = await both(null);
    expect(prepared.session.allowedTools).toContain(
      toolWireName(contract().serverName, 'check_submission'),
    );
  });

  it('accepts what the submit accepts, and saves nothing', async () => {
    const { prepared, check, submit } = await both(PANEL);
    const before = structuredClone(store.activityRecords.get(RECORD)?.outputData ?? null);
    const dry = (await check.handler(
      { candidate: { ...CONSOLIDATED, disposition: ACCOUNTED } },
      TOOL_CTX,
    )) as { kind: string; notRun: string[] };
    expect(dry.kind).toBe('accepted');
    expect(Array.isArray(dry.notRun)).toBe(true);
    expect(store.activityRecords.get(RECORD)?.outputData ?? null).toEqual(before);
    expect(prepared.session.state.submitted()).toBeUndefined();
    expect(prepared.session.state.rejections()).toEqual([]);
    expect(await callAsHost(submit, { ...CONSOLIDATED, disposition: ACCOUNTED })).toEqual({
      ok: true,
    });
  });

  it('refuses an invalid disposition with the submit’s own reason, recording no rejection', async () => {
    const { prepared, check, submit } = await both(PANEL);
    const bad = { ...CONSOLIDATED, disposition: ACCOUNTED.slice(0, 2) };
    const dry = (await check.handler({ candidate: bad }, TOOL_CTX)) as {
      kind: string;
      refusal: { reason: string; codes: string[] };
    };
    expect(dry.kind).toBe('gate');
    expect(prepared.session.state.rejections()).toEqual([]);
    const live = errorOf(await callAsHost(submit, bad));
    expect(live).toBe(dry.refusal.reason);
    expect(prepared.session.state.rejections().at(-1)?.codes).toEqual(dry.refusal.codes);
  });

  it("refuses the contract's gate and the schema as the submit does", async () => {
    const { check, submit } = await both(null);
    const forbidden = { ...CONSOLIDATED, note: 'forbidden' };
    const gate = (await check.handler({ candidate: forbidden }, TOOL_CTX)) as {
      kind: string;
      refusal: { reason: string };
    };
    expect(gate.kind).toBe('gate');
    expect(errorOf(await callAsHost(submit, forbidden))).toBe(gate.refusal.reason);
    const schema = (await check.handler(
      { candidate: { verdict: 'maybe', findings: [], note: 'x' } },
      TOOL_CTX,
    )) as { kind: string };
    expect(schema.kind).toBe('schema');
    expect((await callAsHost(submit, { verdict: 'maybe', findings: [], note: 'x' })).ok).toBe(
      false,
    );
  });

  it('refuses a call with no candidate object', async () => {
    const { check } = await both(null);
    await expect(check.handler({ candidate: 'x' }, TOOL_CTX)).rejects.toThrow(/candidate/u);
  });
});
