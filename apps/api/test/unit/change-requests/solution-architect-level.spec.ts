// The solution architect at its level (design-levels-adoption Phase 5): the interfaces it names
// between its components and the advisory check that every one joins components the design has
// (5.1); the fields that are the detailed design's gone from its submit, a stored design from
// before still parsed and rendered, the review surface reading verification from the detailed
// design (5.2); and a revise of a design delivered before the change accepted with those fields
// carried (6.6).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { architectInterfacesCheck } from '../../../src/change-requests/core/activities/solution-design/checks/interfaces.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import {
  ARCHITECT_GATE_CHECK_IDS,
  designGateFindings,
  withCarriedFields,
} from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { designPartsOf } from '../../../src/change-requests/core/activities/solution-design/parts.js';
import { renderDesignDocs } from '../../../src/change-requests/core/activities/solution-design/renderers.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import {
  storedSubmitDesignSchema,
  submitDesignSchema,
} from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { advertisedDesignSchema } from '../../../src/change-requests/core/activities/solution-design/server-filled.js';
import { traceabilityOf } from '../../../src/change-requests/core/design-review/review-state.js';
import {
  foundSomething,
  recordedChecksIn,
  renderRecordedChecks,
} from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { createNullHost } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';

import {
  BASE,
  baseRef,
  FAILED_ID,
  type ReviseWorld,
  RUN,
  reviseDesignContract,
  reviseEngine,
  reviseWorld,
  runContext,
} from './_revise-fixture.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// The hermetic context the canned full design passes its gate in: the canned triage's points, the
// intake's R1/R2, no map, no listing.
function ctx(over: Partial<DesignGateContext> = {}): DesignGateContext {
  return {
    triage: {
      depth: 'full',
      mustCover: [
        { id: 'C1', point: 'How the new operation is exposed' },
        { id: 'C2', point: 'How results are formatted for printing' },
      ],
      requiredAnalyses: ['failure_modes'],
    },
    requirementIds: ['R1', 'R2'],
    draft: { decisions: () => [], contradictionFlags: () => [] },
    listing: null,
    knownDecisionMemoryIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
    ...over,
  };
}

function canned(): SubmitDesignInput {
  return nullDesignPayload('full', ['R1', 'R2']);
}

// The canned design with one interface reaching a component it does not have.
function untraced(): SubmitDesignInput {
  return {
    ...canned(),
    interfaces: [
      { id: 'I1', from: 'P1', to: 'P9', carries: 'The operation name, to nobody.' },
      { id: 'I2', from: 'P2', to: 'external', carries: 'Nothing leaves the library.' },
    ],
  };
}

// Whether the canned design with this one interface parses as a submission.
function submitsWith(entry: Record<string, unknown>): boolean {
  return submitDesignSchema.safeParse({ ...canned(), interfaces: [entry] }).success;
}

// A record without one of its keys.
function without(record: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([field]) => field !== key));
}

function render(payload: SubmitDesignInput): Map<string, string> {
  const docs = renderDesignDocs({
    crNumber: 5,
    crSlug: 'x',
    crTitle: 'X',
    revision: 1,
    payload,
    coChange: { partners: [], commitsScanned: 0 },
    degraded: false,
    today: '2026-11-07',
  });
  return new Map(docs.map((doc) => [path.basename(doc.relativePath), doc.content]));
}

function designMd(payload: SubmitDesignInput): string {
  return render(payload).get('design.md') ?? '';
}

// ── 5.1 the interfaces and their check ───────────────────────────────────────

describe('the interfaces between components (5.1)', () => {
  it('are asked for: ids I<n>, from a component key, to a key or external, what they carry', () => {
    for (const option of advertisedDesignSchema.options) {
      const element = option.shape.interfaces.unwrap().element;
      expect(Object.keys(element.shape)).toEqual(['id', 'from', 'to', 'carries']);
    }
    const ok = { id: 'I3', from: 'P1', to: 'external', carries: 'A webhook out.' };
    expect(submitsWith(ok)).toBe(true);
    expect(submitsWith({ ...ok, id: 'X1' })).toBe(false);
    expect(submitsWith({ ...ok, from: 'Entry point' })).toBe(false);
    expect(submitsWith({ ...ok, to: 'somewhere' })).toBe(false);
  });

  it('`architect.interfaces` is registered, declared on the architect level, and advisory', () => {
    expect(LEVEL_REGISTRY.check('architect.interfaces')).toBe(architectInterfacesCheck);
    expect(LEVEL_REGISTRY.checksOf('architect').map((check) => check.id)).toContain(
      'architect.interfaces',
    );
    expect(architectInterfacesCheck.mode).toBe('advisory');
  });

  it('reports an interface naming a component the design does not have, per interface', () => {
    const result = architectInterfacesCheck.run(untraced(), null);
    expect(result.findings).toEqual([
      { rule: 'interface_endpoint_unknown', entries: ['I1 → P9'], known: ['P1', 'P2'] },
    ]);
    expect(result.items).toEqual([
      {
        kind: 'part',
        id: 'interface I1',
        outcome: 'flagged',
        codes: ['interface_endpoint_unknown'],
      },
      { kind: 'part', id: 'interface I2', outcome: 'clear' },
    ]);
    expect(architectInterfacesCheck.run(canned(), null).findings).toEqual([]);
    // A design stored before interfaces has none, and nothing to say.
    const before = without(canned(), 'interfaces') as SubmitDesignInput;
    expect(architectInterfacesCheck.run(before, null)).toMatchObject({ findings: [], items: [] });
  });

  it('in advisory mode: the submit is accepted, and the result recorded for the reviewer', () => {
    const payload = untraced();
    expect(designGateFindings(payload, ctx())).toEqual([]);
    expect(solutionDesignContract.gate(payload, ctx())).toBeNull();

    const output = solutionDesignContract.toOutput(payload, ctx());
    // Every check of the gate is recorded in full (plan-review-on-the-shared-doer-reviewer-base
    // 4.1); the interfaces check is the one that found something.
    const recorded = recordedChecksIn(output);
    expect(recorded.map((check) => check.checkId)).toEqual([...ARCHITECT_GATE_CHECK_IDS]);
    expect(recorded.filter((check) => foundSomething(check))).toEqual([
      {
        checkId: 'architect.interfaces',
        describe: architectInterfacesCheck.describe,
        mode: 'advisory',
        codes: ['interface_endpoint_unknown'],
        findings: [
          { rule: 'interface_endpoint_unknown', entries: ['I1 → P9'], known: ['P1', 'P2'] },
        ],
        items: [
          {
            kind: 'part',
            id: 'interface I1',
            outcome: 'flagged',
            codes: ['interface_endpoint_unknown'],
          },
          { kind: 'part', id: 'interface I2', outcome: 'clear' },
        ],
      },
    ]);
    // What the design reviewer's brief shows of it (`withProducerChecks`).
    expect(renderRecordedChecks(recorded, LEVEL_REGISTRY.checksOf('architect'))).toContain(
      '- `architect.interfaces` (advisory): every interface joins components the design has',
    );
    expect(renderRecordedChecks(recorded, LEVEL_REGISTRY.checksOf('architect'))).toContain(
      'part `interface I1`: flagged',
    );
    // A design whose interfaces all hold finds nothing: every check recorded, clear.
    const clear = recordedChecksIn(solutionDesignContract.toOutput(canned(), ctx()));
    expect(clear.map((check) => check.checkId)).toEqual([...ARCHITECT_GATE_CHECK_IDS]);
    expect(clear.filter((check) => foundSomething(check))).toEqual([]);
  });

  it('renders an Interfaces section, its ends by key and name', () => {
    const md = designMd(canned());
    expect(md).toContain('## Interfaces');
    expect(md).toContain(
      '| I1 | P1 Arithmetic entry point | P2 Second operation | The operation name and its operands in, the unformatted result back. |',
    );
    expect(md).not.toContain('## Interface changes');
    expect(md).not.toContain('## Data model changes');
    expect(designMd({ ...canned(), interfaces: [] })).toContain(
      '## Interfaces\n\nNone — no component talks to another or to the outside.',
    );
  });

  it('is a revise part, `interface I<n>`, and what changed names it', () => {
    expect(designPartsOf(canned())).toContain('interface I1');
    const edited = {
      ...canned(),
      interfaces: [{ id: 'I1', from: 'P1', to: 'P2', carries: 'The operands only.' }],
    };
    expect(solutionDesignProtocol.whatChanged(canned(), edited)).toEqual(['interface I1']);
    const applied = solutionDesignProtocol.apply?.(canned(), [
      {
        op: 'insert',
        part: 'interface I2',
        after: 'interface I1',
        value: { id: 'I2', from: 'P2', to: 'external', carries: 'Nothing.' },
      },
    ]);
    expect(applied).toMatchObject({
      payload: { interfaces: [{ id: 'I1' }, { id: 'I2', to: 'external' }] },
    });
  });
});

// ── 5.2 the fields that are the detailed design's ────────────────────────────

// CR-3's design exactly as the develop database stored it: a whole design from before the split,
// with interface and data-model changes, analyses and verification.
function cr3(): Record<string, unknown> {
  const raw = readFileSync(
    path.join(HERE, '../../fixtures/prior-outputs/cr-3/solution_architect.json'),
    'utf8',
  );
  return (JSON.parse(raw) as { payload: Record<string, unknown> }).payload;
}

const LEGACY = ['interfaceChanges', 'dataModelChanges', 'verification', 'analyses'] as const;

describe("the detailed design's fields leave the architect's submit (5.2)", () => {
  it('the submit schema and every shape the architect is shown carry none of them', () => {
    for (const union of [submitDesignSchema, advertisedDesignSchema]) {
      for (const option of union.options) {
        for (const field of LEGACY) expect(Object.keys(option.shape)).not.toContain(field);
      }
    }
    const parsed = submitDesignSchema.parse(cr3()) as Record<string, unknown>;
    for (const field of LEGACY) expect(parsed).not.toHaveProperty(field);
  });

  it('a stored design from before still parses with them, and renders their sections', () => {
    const stored = cr3();
    const parsed = storedSubmitDesignSchema.parse(stored);
    expect(parsed.interfaceChanges).toEqual(stored['interfaceChanges']);
    expect(parsed.dataModelChanges).toEqual(stored['dataModelChanges']);
    expect(parsed.verification).toEqual(stored['verification']);
    expect(parsed.analyses).toEqual(stored['analyses']);
    expect(parsed).not.toHaveProperty('interfaces');
    const docs = render(parsed);
    const md = docs.get('design.md') ?? '';
    expect(md).toContain('## Interface changes');
    expect(md).toContain('## Data model changes');
    expect(md).not.toContain('## Interfaces\n');
    expect(docs.get('traceability.md')).toContain('## Verification');
  });

  it("a high-level design's sections for them name no part to edit", () => {
    for (const anchor of [
      'design.md#Interface changes',
      'risks.md#Failure matrix',
      'traceability.md#Verification',
    ]) {
      expect(solutionDesignProtocol.partsAt?.(anchor, canned())).toEqual([]);
    }
  });
});

describe('the review surface reads verification from the detailed design (5.2)', () => {
  const highLevel = {
    altitude: 'high',
    components: [{ name: 'Entry point', satisfies: ['R1'] }],
    // A design from before the change may still carry its own; a high-level one's is never read.
    verification: [{ requirementId: 'R1', method: 'inspection', shape: 'example', strategy: 'x' }],
  };
  const detailed = {
    verification: [
      { requirementId: 'R1', method: 'test', shape: 'example', strategy: 'The entry spec.' },
    ],
  };

  it("a high-level design's rows carry the detailed design's verification", () => {
    const traced = traceabilityOf(highLevel, detailed);
    expect(traced.verificationIn).toBe('detailed-design.md#Verification');
    expect(traced.rows).toEqual([
      {
        requirementId: 'R1',
        components: ['Entry point'],
        verification: [{ method: 'test', shape: 'example', strategy: 'The entry spec.' }],
      },
    ]);
  });

  it('none before a detailed design is delivered', () => {
    expect(traceabilityOf(highLevel).rows).toEqual([
      { requirementId: 'R1', components: ['Entry point'], verification: [] },
    ]);
    expect(traceabilityOf(highLevel, null).rows[0]?.verification).toEqual([]);
  });

  it('a whole design from before the split reads its own', () => {
    const whole = without(highLevel, 'altitude');
    expect(traceabilityOf(whole, detailed).rows[0]?.verification).toEqual([
      { method: 'inspection', shape: 'example', strategy: 'x' },
    ]);
  });
});

// ── 6.6 a revise of a design delivered before the change ──────────────────────

const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    // Nothing here reads the events.
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
};

// What a high-level design delivered before 5.2 was stored with: no interfaces, and the detailed
// design's fields the architect then still carried.
const OLD_FIELDS = {
  interfaceChanges: [
    {
      name: 'Operation dispatch',
      change: 'Accepts the second operation by name.',
      citations: [{ path: 'README.md', justification: 'The fixture names the entry point.' }],
    },
  ],
  dataModelChanges: [],
  verification: [
    {
      requirementId: 'R1',
      method: 'test',
      shape: 'example',
      strategy: 'A unit test calls both operations.',
    },
  ],
} as const;

describe('a revise of a design delivered before the change (6.6)', () => {
  let world: ReviseWorld;

  beforeEach(async () => {
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    const fresh = await reviseWorld();
    // The cycle-1 delivery as one from before 5.2 stored it.
    const rest = without(fresh.base, 'interfaces');
    const base = storedSubmitDesignSchema.parse({ ...rest, ...OLD_FIELDS }) as Record<
      string,
      unknown
    >;
    const record = fresh.store.activityRecords.get(BASE);
    if (record === undefined) throw new Error('no base record');
    // A record from before the writer saved a payload fingerprint (3.3) carries none: its digest is
    // computed from the payload.
    const delivered = Object.fromEntries(
      Object.entries((record.outputData?.['delivered'] ?? {}) as Record<string, unknown>).filter(
        ([key]) => key !== 'payloadDigest',
      ),
    );
    fresh.store.activityRecords.set(BASE, {
      ...record,
      outputData: { ...record.outputData, payload: base, delivered },
    });
    world = { ...fresh, base, digest: payloadDigest(base) };
  });

  afterEach(() => {
    world.cleanup();
    resetDecisionMemory();
    resetCoChangeIndex();
  });

  function stored(): Record<string, unknown> {
    const output = world.store.activityRecords.get(RUN)?.outputData ?? {};
    return output['payload'] as Record<string, unknown>;
  }

  it('the submit tool accepts the envelope: only the edited part changed, the old fields not', async () => {
    const contract = await reviseDesignContract();
    const prepared = await reviseEngine(world).prepare(
      { contract, activityRole: 'designer' },
      createNullHost('full'),
      runContext(world),
    );
    const tool = prepared.session.sessionTools.tools.find(
      (candidate) => candidate.name === contract.submitTool,
    );
    if (tool === undefined) throw new Error('no submit tool');
    await tool.handler(
      {
        base: baseRef(world),
        edits: [
          {
            op: 'replace',
            part: 'goals',
            value: [...(world.base['goals'] as string[]), 'Name the entry point callers use.'],
          },
        ],
        fixes: [{ part: 'goals', entries: [FAILED_ID], reason: 'The goals name the entry point.' }],
      },
      TOOL_CTX,
    );
    const submitted = prepared.session.state.submitted() as SubmitDesignInput;
    expect(
      solutionDesignProtocol
        .whatChanged(world.base as SubmitDesignInput, submitted)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['fixes', 'goals']);
  });

  it('the Null host delivers it, stored with the base’s fields carried and its sections rendered', async () => {
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: 'designer' },
      createNullHost('dispute'),
      runContext(world),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    const payload = stored();
    expect(payload['interfaceChanges']).toEqual(OLD_FIELDS.interfaceChanges);
    expect(payload['verification']).toEqual(OLD_FIELDS.verification);
    expect(payload['dataModelChanges']).toEqual([]);
    expect(payload).not.toHaveProperty('interfaces');
    const md = designMd(payload as SubmitDesignInput);
    expect(md).toContain('## Interface changes');
    expect(md).not.toContain('## Interfaces\n');
  });

  it('carries exactly the base’s: what a revise sends for them is not taken, and a new base gains none', () => {
    const revise: ReviseBase = {
      baseRecordId: BASE,
      baseDigest: world.digest,
      basePayload: world.base,
      failedList: [],
    };
    const sent = {
      ...canned(),
      interfaces: [],
      verification: [{ requirementId: 'R2', method: 'test', shape: 'example', strategy: 'y' }],
    } as SubmitDesignInput;
    const carried = withCarriedFields(sent, { revise }) as Record<string, unknown>;
    expect(carried['verification']).toEqual(OLD_FIELDS.verification);
    expect(carried['interfaceChanges']).toEqual(OLD_FIELDS.interfaceChanges);
    expect(carried).not.toHaveProperty('interfaces');

    const newBase: ReviseBase = { ...revise, basePayload: canned() };
    const onNew = withCarriedFields(sent, { revise: newBase }) as Record<string, unknown>;
    expect(onNew).not.toHaveProperty('verification');
    expect(onNew['interfaces']).toEqual([]);
    // No revise: the payload as it is.
    expect(withCarriedFields(sent, {})).toBe(sent);
  });

  it("an old design's fields are no part a revise edits", () => {
    const result = solutionDesignProtocol.apply?.(world.base as SubmitDesignInput, [
      { op: 'replace', part: 'verification', value: [] },
    ]);
    expect(result).toMatchObject({ error: expect.stringContaining("the detailed design's") });
    expect(designPartsOf(world.base as SubmitDesignInput)).not.toContain('verification');
  });
});
