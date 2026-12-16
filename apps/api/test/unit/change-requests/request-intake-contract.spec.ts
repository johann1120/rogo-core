// `request_intake@1` — the intake as a structured contract (architecture-
// review Phase 12): its canned payloads pass its own schema and gate, its
// gate reads the LIVE draft once bound, its documents land under the CR's
// assessment directory, and its output hoists what downstream gates read.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { requestIntakeContract } from '../../../src/change-requests/core/activities/request-intake/index.js';
import { nullRequestIntakePayload } from '../../../src/change-requests/core/activities/request-intake/null-payload.js';
import { renderRequestIntakeDocs } from '../../../src/change-requests/core/activities/request-intake/renderers.js';
import { numberAcceptanceCriteria } from '../../../src/change-requests/core/intake/acceptance-criteria.js';
import { GATE_RULES } from '../../../src/change-requests/core/intake/assessment/gate.js';
import { advertisedAssessmentSchema } from '../../../src/change-requests/core/intake/assessment/server-filled.js';
import { AssessmentSessionState } from '../../../src/change-requests/core/intake/assessment/state.js';
import {
  gateSubmit,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

function gateCtx(over?: Partial<Parameters<typeof requestIntakeContract.gate>[1]>) {
  return { factSheet: null, draft: new AssessmentSessionState(), ...over };
}

describe('request_intake@1', () => {
  it('names its tools by wire name and hosts the submit tool', () => {
    expect(requestIntakeContract.allowedTools).toContain(
      `mcp__${requestIntakeContract.serverName}__${requestIntakeContract.submitTool}`,
    );
    const config = requestIntakeContract.buildTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
    });
    expect(config.sessionTools.tools.map((t) => t.name)).toEqual([
      'ask_owner',
      'record_decision',
      'submit_assessment',
    ]);
  });

  it('every canned payload parses and passes the gate against an empty draft', () => {
    for (const scenario of requestIntakeContract.scenarios) {
      const payload = nullRequestIntakePayload(scenario);
      expect(requestIntakeContract.schema.safeParse(payload).success, scenario).toBe(true);
      expect(requestIntakeContract.gate(payload, gateCtx()), scenario).toBeNull();
    }
  });

  it('the gate reads the bound live draft: a recorded decision the payload drops bounces', () => {
    const live = new AssessmentSessionState();
    live.recordDecision({
      id: 'd-1',
      decision: 'Where the section goes',
      chosen: 'At the end',
      reason: 'the owner said so',
      source: 'owner',
    });
    const ctx = gateCtx();
    requestIntakeContract.bindDraft?.(ctx, live);
    expect(ctx.draft).toBe(live);
    const reason = requestIntakeContract.gate(nullRequestIntakePayload('minimal'), ctx);
    expect(reason).toContain('d-1');
  });

  it('a citation to a file the snapshot does not hold bounces; a known one passes', () => {
    const cited = {
      ...nullRequestIntakePayload('minimal'),
      requirements: [
        {
          ...nullRequestIntakePayload('minimal').requirements[0],
          id: 'R1',
          currentBehavior: { description: 'No status section exists.', citation: 'README.md:1' },
        },
      ],
    } as Parameters<typeof requestIntakeContract.gate>[0];
    expect(
      requestIntakeContract.gate(cited, gateCtx({ listing: listingOf(['README.md']) })),
    ).toBeNull();
    expect(
      requestIntakeContract.gate(cited, gateCtx({ listing: listingOf(['src/a.ts']) })),
    ).toContain('README.md');
  });

  it('renders the assessment documents inside the CR directory and hoists the routing', () => {
    const payload = nullRequestIntakePayload('full');
    const ctx = gateCtx();
    const docs = renderRequestIntakeDocs(
      payload,
      { crNumber: 7, crSlug: 'demo', crTitle: 'Demo', degraded: false, today: '2026-09-02' },
      ctx,
    );
    expect(docs.map((d) => d.relativePath)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/CR-7-demo\/assessment\/requirements\.md$/),
        expect.stringMatching(/CR-7-demo\/assessment\/facts\.md$/),
      ]),
    );
    const output = requestIntakeContract.toOutput(payload, ctx);
    expect(output).toMatchObject({
      shape: 'structured',
      contractId: 'request_intake@1',
      kind: 'change',
      verdict: 'proceed',
      requirementIds: ['R1', 'R2'],
    });
  });
});

// ── acceptance-criterion ids are the server's (pipeline-efficiency #1d) ────
// Positional and looked up by nothing downstream, so Rogo numbers them and
// the model is never asked. CR-3 sent `R1-1, R1-2`, CR-2 `r1-1`: two refusals
// for a value the position already settles.

// A requirement as the model now writes it: criteria with no id.
function asNowSent(): Record<string, unknown> {
  const canned = nullRequestIntakePayload('full');
  return {
    ...canned,
    requirements: canned.requirements.map((requirement) => ({
      ...requirement,
      acceptanceCriteria: [
        { criterion: 'README.md always contains a Status section', shape: 'invariant' },
        { criterion: 'README.md never carries two Status sections', shape: 'invariant' },
      ],
    })),
  };
}

function criteriaIds(payload: Record<string, unknown>): string[][] {
  const requirements = payload['requirements'] as { acceptanceCriteria: { id?: string }[] }[];
  return requirements.map((requirement) =>
    requirement.acceptanceCriteria.map((criterion) => criterion.id ?? '(none)'),
  );
}

describe('request_intake@1 — the server numbers acceptance criteria', () => {
  it('numbers every criterion by its position under its requirement', () => {
    expect(criteriaIds(numberAcceptanceCriteria(asNowSent()))).toEqual([
      ['R1-AC1', 'R1-AC2'],
      ['R2-AC1', 'R2-AC2'],
    ]);
  });

  it("replaces an id the model still sends, whatever its form (CR-3's R1-1, CR-2's r1-1)", () => {
    const sent = asNowSent();
    const [first] = sent['requirements'] as Record<string, unknown>[];
    if (first === undefined) throw new Error('no requirement');
    first['acceptanceCriteria'] = [
      { id: 'R1-1', criterion: 'README.md always has a Status section', shape: 'invariant' },
      { id: 'r1-1', criterion: 'README.md never has two', shape: 'invariant' },
    ];
    expect(criteriaIds(numberAcceptanceCriteria(sent))[0]).toEqual(['R1-AC1', 'R1-AC2']);
  });

  it('leaves what is not the expected shape for the schema to refuse, and never mutates', () => {
    const odd = { requirements: [{ id: 7, acceptanceCriteria: [{}] }, 'R2', { id: 'R3' }] };
    const before = structuredClone(odd);
    expect(numberAcceptanceCriteria(odd)).toEqual(odd);
    expect(odd).toEqual(before);
    expect(numberAcceptanceCriteria({ requirements: 'R1' })).toEqual({ requirements: 'R1' });
  });

  it('a payload with no criterion ids parses and passes the gate once normalised', () => {
    const normalised = requestIntakeContract.normalise?.(asNowSent(), gateCtx()) ?? {};
    const parsed = requestIntakeContract.schema.parse(normalised);
    expect(requestIntakeContract.gate(parsed, gateCtx())).toBeNull();
  });

  // The id half of the AC rule is the finalize path's backstop now; on a
  // submit it can never fire, which is what this pins.
  it('never trips the acceptance-criterion id rule it used to be refused by', () => {
    const payload = requestIntakeContract.schema.parse(numberAcceptanceCriteria(asNowSent()));
    const acRule = GATE_RULES.find((rule) => rule.name === 'acceptance-criteria');
    expect(acRule?.check({ payload, state: new AssessmentSessionState() })).toBeNull();
  });

  it('asks the model for no criterion id — in the tool and in the prompt', () => {
    const tool = buildTools().sessionTools.tools.find((t) => t.name === 'submit_assessment');
    if (tool === undefined) throw new Error('no submit_assessment tool');
    const published = z.toJSONSchema(z.object(tool.inputSchema), {
      io: 'input',
      unrepresentable: 'any',
    });
    expect(criterionFields(published)).toEqual(['criterion', 'shape']);
    expect(criterionFields(z.toJSONSchema(advertisedAssessmentSchema, { io: 'input' }))).toEqual([
      'criterion',
      'shape',
    ]);
    expect(outputSchemaSection(requestIntakeContract, 'tool')).toContain(
      JSON.stringify(
        z.toJSONSchema(advertisedAssessmentSchema, { io: 'input', unrepresentable: 'any' }),
      ),
    );
  });

  // The null `questionId` was refused by the MCP host (-32602) — the tool
  // registered the strict shape, so no repair downstream ever saw it.
  it('accepts through the submit gate a payload with no criterion ids and a null questionId', async () => {
    const persister = new FakeArtifactPersister(seededStore());
    const config = buildTools(persister);
    const submit = config.sessionTools.tools.find((t) => t.name === 'submit_assessment');
    if (submit === undefined) throw new Error('no submit tool');
    const ctx = gateCtx();
    requestIntakeContract.bindDraft?.(ctx, config.state);
    const refused: string[] = [];
    const gated = gateSubmit(submit, requestIntakeContract, ctx, (_rejection, reason) => {
      refused.push(reason);
      return Promise.resolve();
    });
    const sent = {
      ...asNowSent(),
      decisions: [
        {
          id: 'd-1',
          decision: 'Where the section goes',
          chosen: 'At the end',
          reason: 'the owner said so',
          source: 'default',
          questionId: null,
        },
      ],
    };

    await gated.handler(sent, toolContext());

    expect(refused).toEqual([]);
    const submitted = config.state.submitted();
    expect(submitted?.requirements.map((r) => r.acceptanceCriteria.map((c) => c.id))).toEqual([
      ['R1-AC1', 'R1-AC2'],
      ['R2-AC1', 'R2-AC2'],
    ]);
    expect(submitted?.decisions[0]).not.toHaveProperty('questionId');
  });
});

// The fields a published assessment schema asks for per acceptance criterion.
function criterionFields(schema: unknown): string[] {
  const json = schema as {
    properties: {
      requirements: {
        items: { properties: { acceptanceCriteria: { items: { properties: object } } } };
      };
    };
  };
  return Object.keys(
    json.properties.requirements.items.properties.acceptanceCriteria.items.properties,
  );
}

function buildTools(persister = new FakeArtifactPersister(createInMemoryStore())) {
  return requestIntakeContract.buildTools({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister,
    priorOutputs: {},
  });
}

function seededStore() {
  const store = createInMemoryStore();
  const now = new Date('2026-09-25T00:00:00.000Z');
  store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'request_intake',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return store;
}

function toolContext(): SessionToolContext {
  return {
    callId: 'call-1',
    emitEvent: () => {
      // The contract tools emit nothing these tests read.
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
  };
}
