// Deliberate v9 → v10 refresh (one-cr-store Phase 8): the v9 corpus is retained under
// histories/v9/ (and v8's under histories/v8/). Current histories must prove compact checkpoints
// through the CR store (`applyCrChangesFn`), park-bound Updates, and a continue-as-new that carries
// ids only and reads its progress back (`readCrProgressFn`).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CR_PARK_KINDS, type CrProgressState, crProgressStateSchema } from '@rogo/api-schemas';
import { Worker } from '@temporalio/worker';
import { describe, expect, it } from 'vitest';
import { assertCrState, crStateBytes } from '../../src/change-requests/core/state/index.js';
import {
  decodeHistoryFixtureWithMetadata,
  LEGACY_REPLAY_WORKFLOW_ID,
} from '../../src/change-requests/infrastructure/temporal/history-fixture.js';

const HISTORY_DIR = fileURLToPath(new URL('../fixtures/histories/', import.meta.url));
const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
// eslint-disable-next-line security/detect-non-literal-fs-filename -- Constant repository corpus directory.
const files = readdirSync(HISTORY_DIR)
  .filter((name) => name.endsWith('.json'))
  .toSorted((a, b) => a.localeCompare(b));
const histories = files.map((name) => {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Filename from the fixed corpus directory.
  const fixtureText = readFileSync(path.join(HISTORY_DIR, name), 'utf8');
  const decoded = decodeHistoryFixtureWithMetadata(fixtureText);
  return {
    fixtureName: name.slice(0, -5),
    workflowId: decoded.workflowId ?? LEGACY_REPLAY_WORKFLOW_ID,
    history: decoded.history,
  };
});

function jsonPayload(data: Uint8Array | null | undefined): unknown {
  if (data == null) throw new Error('history payload missing');
  return JSON.parse(Buffer.from(data).toString('utf8')) as unknown;
}
type History = (typeof histories)[number]['history'];
// Every result of one activity type in a history, in order.
function activityResults(history: History | undefined, name: string): unknown[] {
  const events = history?.events ?? [];
  const scheduled = new Set(
    events.flatMap((event) =>
      event.activityTaskScheduledEventAttributes?.activityType?.name === name
        ? [String(event.eventId)]
        : [],
    ),
  );
  return events.flatMap((event) => {
    const completed = event.activityTaskCompletedEventAttributes;
    if (completed == null || !scheduled.has(String(completed.scheduledEventId))) return [];
    return [jsonPayload(completed.result?.payloads?.[0]?.data)];
  });
}
// The progress a run started from: what its first read returned (8.3) — never its input's.
function seedOf(name: string): CrProgressState {
  const member = histories.find((item) => item.fixtureName === name);
  const [read] = activityResults(member?.history, 'readCrProgressFn') as {
    progress: { state: unknown } | null;
  }[];
  return crProgressStateSchema.parse(read?.progress?.state);
}
// Every checkpoint the store returned to the run, in order.
function checkpointsOf(history: History | undefined): CrProgressState[] {
  return (activityResults(history, 'applyCrChangesFn') as { progress: { state: unknown } }[]).map(
    (slice) => crProgressStateSchema.parse(slice.progress.state),
  );
}

describe('Temporal replay-determinism gate', () => {
  it('has the fresh v10 corpus and retains both other workflow types', () => {
    expect(histories.length).toBeGreaterThan(15);
    expect(files).toContain('cr-intake-headless-submitted.json');
    expect(files).toContain('run-analysis-busy-then-answered.json');
  });
  it(`replays every one of ${String(histories.length)} histories against current code`, async () => {
    const failures: string[] = [];
    let index = 0;
    for await (const result of Worker.runReplayHistories(
      {
        workflowsPath: WORKFLOWS_PATH,
        // Replay the production transport: its dispatch observer is part of gate accounting.
        interceptors: {
          workflowModules: [
            fileURLToPath(
              new URL(
                '../../src/change-requests/infrastructure/temporal/workflow-generation-interceptor.ts',
                import.meta.url,
              ),
            ),
          ],
        },
      },
      histories,
    )) {
      const fixture = histories[index++];
      if (result.error)
        failures.push(`${fixture?.fixtureName ?? result.workflowId}: ${result.error.message}`);
    }
    expect(failures, failures.join('\n')).toEqual([]);
  }, 180_000);
  it.each(
    CR_PARK_KINDS,
  )('captures %s in round two, exact gate memory and a bound Update', (kind) => {
    const name = `park-${kind.replaceAll('_', '-')}-round2`;
    const seed = seedOf(name);
    assertCrState(seed);
    expect(seed.park).toMatchObject({ kind, cycle: 2 });
    expect(seed.gates['cr/gate']).toMatchObject({
      cycle: 2,
      checkFailures: 2,
      escalationPublished: true,
      failedListRef: { kind: 'failed_list' },
      producerPanelSeats: [{ key: 'm1', recordId: 'member-original' }],
    });
    // The progress names no attempt (one-cr-store 8.4): the producer's stays in its own record.
    expect(seed.steps['cr/producer']).toMatchObject({ assuranceLevel: 3 });
    expect(seed.steps['cr/producer']).not.toHaveProperty('recordIds');
    const history = histories.find((item) => item.fixtureName === name)?.history;
    const accepted = history?.events?.flatMap((event) => {
      const request = event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest;
      if (request?.input?.name !== 'crInput') return [];
      return [jsonPayload(request.input.args?.payloads?.[0]?.data)];
    }) as { parkId: string; generation: number; position: { cycle: number } }[];
    expect(accepted.length).toBeGreaterThan(0);
    expect(
      accepted.every(
        (input) =>
          input.parkId === seed.park?.id &&
          input.generation === seed.generation &&
          input.position.cycle === 2,
      ),
    ).toBe(true);
    const checkpoints = checkpointsOf(history);
    expect(checkpoints.length).toBeGreaterThan(1);
    for (const state of checkpoints) {
      assertCrState(state);
      expect(crStateBytes(state)).toBeLessThan(65_536);
    }
    expect(checkpoints.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  });
  it('retains each continue-as-new run with a stable generation and increasing execution epoch', () => {
    const runs = histories.filter((item) => item.fixtureName.startsWith('continue-as-new-run'));
    expect(runs.length).toBeGreaterThan(1);
    const continuationSeeds = runs.slice(1).map((run) => seedOf(run.fixtureName));
    // Each continuation's input carries ids only; its progress is the store's.
    for (const run of runs.slice(1)) {
      const started = run.history.events?.find(
        (event) => event.workflowExecutionStartedEventAttributes != null,
      )?.workflowExecutionStartedEventAttributes;
      const input = jsonPayload(started?.input?.payloads?.[0]?.data) as Record<string, unknown>;
      expect(input).toMatchObject({ continues: true });
      expect(input).not.toHaveProperty('seed');
    }
    expect(new Set(continuationSeeds.map((seed) => seed.generation))).toEqual(new Set([0]));
    expect(continuationSeeds.every((seed, index) => seed.executionEpoch === index + 1)).toBe(true);
    expect(
      runs
        .slice(0, -1)
        .every(
          (run) =>
            run.history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes != null,
        ),
    ).toBe(true);
    expect(
      runs.at(-1)?.history.events?.at(-1)?.workflowExecutionCompletedEventAttributes,
    ).toBeDefined();
  });
  it('retains a natural interrupted resume, its exact duplicate and the automatic allowance checkpoint', () => {
    const history = histories.find(
      (item) => item.fixtureName === 'interrupted-automatic-resume',
    )?.history;
    expect(history).toBeDefined();
    const events = history?.events ?? [];
    const started = events.find(
      (event) => event.workflowExecutionStartedEventAttributes != null,
    )?.workflowExecutionStartedEventAttributes;
    expect(
      (jsonPayload(started?.input?.payloads?.[0]?.data) as { seed?: unknown }).seed,
    ).toBeUndefined();
    const accepted = events.flatMap((event) => {
      const input = event.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest?.input;
      return input?.name === 'crInput'
        ? [jsonPayload(input.args?.payloads?.[0]?.data) as { id: string }]
        : [];
    });
    const first = accepted[0]?.id;
    expect(first).toBeDefined();
    expect(accepted.filter((input) => input.id === first)).toHaveLength(2);
    const scheduled = events.flatMap((event) => event.activityTaskScheduledEventAttributes ?? []);
    const loads = scheduled.filter((activity) => activity.activityType?.name === 'loadCrInputFn');
    // The original handler, the applying workflow and the later duplicate each read the same durable source.
    expect(
      loads.filter(
        (activity) =>
          (jsonPayload(activity.input?.payloads?.[0]?.data) as { inputId: string }).inputId ===
          first,
      ),
    ).toHaveLength(3);
    const checkpoints = checkpointsOf(history);
    expect(checkpoints.some((state) => state.park?.cause.code === 'worker_shutdown')).toBe(true);
    const final = checkpoints.at(-1);
    expect(final?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    expect(final?.counters['cr/gate-1']).toEqual({
      continuations: 0,
      interruptResumes: 1,
      retries: 1,
    });
    expect(final?.counters['cr/act-2']).toEqual({
      continuations: 0,
      interruptResumes: 0,
      retries: 1,
    });
  });
});
