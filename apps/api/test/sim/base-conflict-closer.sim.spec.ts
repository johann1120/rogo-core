// A merge conflict with the target branch at the close (merge-conflict-with-main 4.6), on the REAL
// `crWorkflow` and the REAL default CR definition: a person holds `integration_review`; develop
// moves while its ticket waits; on the approval `cr_closer` finds the merge conflicting and throws
// `BaseConflictError` with its conflict recorded — the CR parks on it (`base_conflict`, resume or
// redo, no override), and nothing integrates. Merged (the merge route resumes the run), the closer
// runs again and the close lands.
//
// Moved from test/e2e/base-conflict's "at the close" case (_plans/e2e-to-integration-tests/
// inventory.md). The view, the decisions and the merge itself are integration/base-conflict-routes
// and integration/simple-git-service; the closer's `integrated: true` after a merge is
// unit/change-requests/base-mergeable-executor.

import { ApplicationFailure } from '@temporalio/common';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { freezeGateValidatorRoles } from '../../src/change-requests/core/pipeline/freeze-gate-validator-roles.js';
import { projectionStatus } from '../../src/change-requests/core/state/view.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { problemOf } from '../../src/shared/core/domain/problem.js';
import { TestBaseConflicts } from '../_helpers/store-records.js';
import {
  bundleCr,
  type CrRun,
  crInput,
  decide,
  delivered,
  runCr,
  ticketFor,
  typesOf,
  untilState,
  untilTicket,
} from './_human.js';
import { readV9Evidence, signalV9, v9Snapshot } from './_v9.js';

const CR_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('cr'));
const PHASE_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('phase'));
const CONFLICTED = ['_rogo/change-requests/CR-1-close/requirements.md', 'design/design.md'];

const count = (run: CrRun, type: string) =>
  run.calls.filter((call) => call.activityType === type).length;

describe('a merge conflict at the close (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);

  it('at the close: develop moves while the integration review waits; the closer parks; merged, it lands', async () => {
    const conflicts = new TestBaseConflicts();
    // Develop has moved: the closer's merge check conflicts until the person's merge lands.
    let developMoved = true;
    const input = crInput('conflict-at-close', CR_DEFINITION, PHASE_DEFINITION);
    const execute = async (call: ExecuteActivityFnInput) => {
      if (call.activityType === 'design_triage')
        return delivered(call, { summary: 'minimal', depth: 'minimal', assuranceLevel: 1 });
      if (call.activityType === 'integration_review') return ticketFor(call);
      if (call.activityType === 'cr_closer') {
        if (!developMoved) return delivered(call, { integrated: true });
        if (call.recordId === undefined) throw new Error('the closer has no record');
        await conflicts.open(
          {
            changeRequestId: call.changeRequestId,
            source: 'check',
            redoRequestId: null,
            activityType: call.activityType,
            targetBranch: 'develop',
            targetSha: 'develop-tip',
            oursSha: 'feature-tip',
            commits: [],
            commitsTotal: 0,
            files: CONFLICTED,
          },
          [],
          call.recordId,
        );
        throw ApplicationFailure.nonRetryable(
          `Merge conflict with develop in ${CONFLICTED.join(', ')}`,
          'BaseConflictError',
        );
      }
      return delivered(call);
    };

    const run = await runCr(bundle, {
      input,
      execute,
      drive: async (handle, live) => {
        await untilTicket(handle, 'integration_review');
        expect(count(live, 'cr_closer')).toBe(0);
        await decide(handle, 'integration_review', 'approved');

        // The approval reaches the closer, which parks on the conflict.
        const parked = await untilState(handle, (state) => state.park !== null);
        const closer = live.calls.findLast((call) => call.activityType === 'cr_closer');
        if (closer?.recordId === undefined) throw new Error('the closer never ran');
        expect(parked.position.activityType).toBe('cr_closer');
        // The snapshot names the closer's attempt the park is on, read by placement (8.4).
        const snapshot = v9Snapshot(live.env.nativeConnection, parked);
        expect(snapshot.park).toMatchObject({
          cause: { code: 'base_conflict' },
          recordIds: [closer.recordId],
          allowedInputs: ['resume', 'redo'],
        });
        const reasonRef = parked.park?.reasonRef;
        if (!reasonRef) throw new Error('the park has no reason');
        const view = projectionStatus(
          {
            state: snapshot,
            generation: parked.generation,
            seq: parked.seq,
            updatedAt: new Date().toISOString(),
          },
          { cr: input.definition, phase: input.phaseDefinition },
          { reason: readV9Evidence(live.env.nativeConnection, reasonRef.id) },
        );
        expect(
          problemOf({
            view,
            records: [
              {
                id: closer.recordId,
                phaseId: null,
                activityType: 'cr_closer',
                status: 'failed',
                createdAt: new Date(),
              },
            ],
            baseConflict: await conflicts.current(parked.crId),
          }),
        ).toMatchObject({
          activityType: 'cr_closer',
          activityRecordId: closer.recordId,
          conflict: {
            activityType: 'cr_closer',
            files: CONFLICTED.map((path) => expect.objectContaining({ path }) as unknown),
          },
          overridable: false,
        });

        // Merged: the merge route resumes the run, and the closer runs again on a clean merge.
        developMoved = false;
        expect((await signalV9(handle, 'resume')).accepted).toBe(true);
        return { closerRecord: closer.recordId };
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    // The order: the person's approval, the closer parked, then — merged — the closer again, last.
    expect(typesOf(run.calls).slice(-3)).toEqual(['integration_review', 'cr_closer', 'cr_closer']);
    const closers = run.calls.filter((call) => call.activityType === 'cr_closer');
    expect(closers[1]?.recordId).not.toBe(run.driven.closerRecord);
    expect(run.states.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  });
});
