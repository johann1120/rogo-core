import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDefaultDefinition } from '../../../api/src/change-requests/core/pipeline/CodeWorkflowDefinitionService';
import {
  checkpointCrFixture,
  completedFixtureGate,
  completedFixtureStep,
  freezeCrFixture,
} from '../e2e/_helpers/crState';

const api = vi.hoisted(() => ({ apiGet: vi.fn(), psqlExec: vi.fn() }));
vi.mock('../e2e/_helpers/api', () => api);

const CR_ID = '00000000-0000-4000-8000-0000000ee061';
const REVISION_ID = '00000000-0000-4000-8000-0000000ee064';
const OUTPUT = {
  shape: 'structured',
  payload: { goals: ["Keep the person's exact accepted revision"] },
};
const INPUT = {
  cycle: 2,
  recordIds: [REVISION_ID],
  reviseRecordIds: [REVISION_ID],
  reviseOutputs: [OUTPUT],
  decisions: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  api.apiGet.mockResolvedValue({
    data: {
      workflowDefinition: buildDefaultDefinition('cr'),
      phaseWorkflowDefinition: buildDefaultDefinition('phase'),
    },
  });
});

describe('browser canonical revision fixture evidence', () => {
  it('retains exact ordered revise outputs under an owned durable reference in the same checkpoint transaction', async () => {
    const fixture = await freezeCrFixture(CR_ID, (fixture) => {
      completedFixtureStep(fixture, 'solution_architect', [REVISION_ID], { cycle: 2 });
      completedFixtureGate(fixture, 'solution_architect', INPUT);
    });
    const gate = fixture.state.gates['cr/default-cr-3'];
    const ref = gate?.failedListRef;
    expect(ref).toEqual({ kind: 'failed_list', id: expect.stringMatching(/^[a-f0-9]{64}$/) });
    if (ref === undefined || ref === null) throw new Error('missing declared revision evidence');
    expect(fixture.evidence.get(ref.id)?.payload).toEqual({
      recordIds: [REVISION_ID],
      memory: { reviseOutputs: [OUTPUT] },
    });
    const sql = api.psqlExec.mock.calls.at(-1)?.[0];
    expect(sql).toContain('BEGIN;');
    expect(sql).toContain('INSERT INTO shared.blobs');
    expect(sql).toContain("UPDATE change_requests.cr SET doc = jsonb_set(doc, '{evidence}'");
    expect(sql).toContain(CR_ID);
    expect(sql).toContain("person''s exact accepted revision");
    expect(sql).toContain(
      'INSERT INTO change_requests.cr (cr_id, doc, generation, version, status, waiting_on)',
    );
    expect(sql).toContain('already holds other content');
    expect(sql).toContain('COMMIT;');
  });

  it('refuses revision IDs without their explicit accepted output', async () => {
    await expect(
      freezeCrFixture(CR_ID, (fixture) => {
        completedFixtureGate(fixture, 'solution_architect', { ...INPUT, reviseOutputs: [] });
      }),
    ).rejects.toThrow('aligned exact output declarations');
  });

  it('refuses unaligned output arrays rather than inventing a revision result', async () => {
    await expect(
      freezeCrFixture(CR_ID, (fixture) => {
        completedFixtureGate(fixture, 'solution_architect', { ...INPUT, reviseRecordIds: [] });
      }),
    ).rejects.toThrow('aligned exact output declarations');
  });

  it('keeps gates with no revision free of invented evidence', async () => {
    const fixture = await freezeCrFixture(CR_ID, (fixture) => {
      completedFixtureGate(fixture, 'solution_architect', {
        cycle: 1,
        recordIds: [],
        decisions: {},
      });
    });
    expect(fixture.evidence.size).toBe(0);
    expect(fixture.state.gates['cr/default-cr-3']?.failedListRef).toBeNull();
  });

  it('keeps bulky accepted revision content out of bounded current state', async () => {
    const large = { text: 'complete retained design '.repeat(10_000) };
    const fixture = await freezeCrFixture(CR_ID, (fixture) => {
      completedFixtureStep(fixture, 'solution_architect', [REVISION_ID]);
      completedFixtureGate(fixture, 'solution_architect', { ...INPUT, reviseOutputs: [large] });
    });
    expect(JSON.stringify(fixture.state).length).toBeLessThan(64 * 1024);
    expect([...fixture.evidence.values()][0]?.payload).toEqual({
      recordIds: [REVISION_ID],
      memory: { reviseOutputs: [large] },
    });
  });

  it('allows repeating the same evidence and refuses changing content under its identity', async () => {
    const fixture = await freezeCrFixture(CR_ID, (fixture) => {
      completedFixtureStep(fixture, 'solution_architect', [REVISION_ID]);
      completedFixtureGate(fixture, 'solution_architect', INPUT);
    });
    expect(() => completedFixtureGate(fixture, 'solution_architect', INPUT)).not.toThrow();
    expect(() =>
      completedFixtureGate(fixture, 'solution_architect', {
        ...INPUT,
        reviseOutputs: [{ different: true }],
      }),
    ).toThrow('another accepted revision');
    expect(() => {
      checkpointCrFixture(fixture);
    }).not.toThrow();
  });
});
