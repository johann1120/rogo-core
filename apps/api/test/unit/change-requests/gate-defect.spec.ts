// Repeated refusals of inherited content stop as a gate defect, independent of a contract or
// runner's rejected-submit ceiling. The identities survive draft hydration and never use prose.
import type { SubmitRejection } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { GateDefectError } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  buildSdkMcpServers,
  type SdkToolHostModule,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk-tool-host.js';
import { DraftState } from '../../../src/change-requests/core/structured-contract/draft-state.js';
import {
  carriedRefusalItems,
  recordedGateDefect,
  repeatedCarriedRefusal,
} from '../../../src/change-requests/core/structured-contract/gate-defect.js';
import {
  composeContractSession,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import type { GateRefusal } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const ITEM = {
  code: 'doc_unknown_id',
  field: 'documentConformance',
  key: 'documentId',
  id: 'rule.old',
};
const ROW = {
  documentId: 'rule.old',
  status: 'not_applicable',
  reason: 'The earlier round needed it.',
};
const BASE = { documentConformance: [ROW], deferredSpecs: ['old.spec.ts'] };
const CTX = { revise: { baseRecordId: 'base-record', basePayload: BASE, failedList: [] } };
const REFUSAL: GateRefusal = {
  reason: 'Any wording.',
  codes: ['doc_unknown_id'],
  items: [{ code: ITEM.code, item: { field: ITEM.field, key: ITEM.key, id: ITEM.id } }],
};
const rejection = (carriedItems = [ITEM]): SubmitRejection => ({
  kind: 'gate',
  issues: [],
  codes: [ITEM.code],
  carriedItems,
});

describe('a gate defect is the same code on the same unchanged carried item three submits running', () => {
  it('names only items carried unchanged, not authored rows, another item, or a first delivery', () => {
    expect(carriedRefusalItems(REFUSAL, BASE, CTX)).toEqual([ITEM]);
    expect(
      carriedRefusalItems(
        REFUSAL,
        { ...BASE, documentConformance: [{ ...ROW, reason: 'Authored fix.' }] },
        CTX,
      ),
    ).toEqual([]);
    expect(carriedRefusalItems(REFUSAL, { documentConformance: [] }, CTX)).toEqual([]);
    expect(carriedRefusalItems(REFUSAL, BASE, {})).toEqual([]);
    const spec: GateRefusal = {
      reason: 'Not in diff.',
      codes: ['deferred_spec_not_in_diff'],
      items: [
        { code: 'deferred_spec_not_in_diff', item: { field: 'deferredSpecs', id: 'old.spec.ts' } },
      ],
    };
    expect(carriedRefusalItems(spec, BASE, CTX)).toEqual([
      { code: 'deferred_spec_not_in_diff', field: 'deferredSpecs', id: 'old.spec.ts' },
    ]);
  });

  it('stops at three, resets on a different code/item or an authored repair, and handles extra findings', () => {
    expect(repeatedCarriedRefusal([rejection(), rejection()])).toBeNull();
    expect(repeatedCarriedRefusal([rejection(), rejection(), rejection()])).toEqual(ITEM);
    expect(
      repeatedCarriedRefusal([rejection(), rejection([{ ...ITEM, code: 'other' }]), rejection()]),
    ).toBeNull();
    expect(
      repeatedCarriedRefusal([
        rejection(),
        rejection([{ ...ITEM, id: 'rule.other' }]),
        rejection(),
      ]),
    ).toBeNull();
    expect(repeatedCarriedRefusal([rejection(), rejection([]), rejection()])).toBeNull();
    expect(
      repeatedCarriedRefusal([
        rejection(),
        rejection([ITEM, { ...ITEM, id: 'rule.other' }]),
        rejection(),
      ]),
    ).toEqual(ITEM);
  });

  it('keeps the count across a draft restart, with only ids and no source content', () => {
    const before = new DraftState('contract-a');
    before.recordRejection(rejection());
    before.recordRejection(rejection());
    const after = new DraftState('contract-a');
    after.hydrate(before.draftPatch());
    expect(repeatedCarriedRefusal(after.rejections())).toBeNull();
    after.recordRejection(rejection());
    expect(repeatedCarriedRefusal(after.rejections())).toEqual(ITEM);
    expect(JSON.stringify(after.draftPatch())).not.toContain(ROW.reason);
  });

  it('an accepted submit resets the streak even if it accepted the same payload', () => {
    const state = new DraftState('contract');
    state.recordRejection(rejection());
    state.recordRejection(rejection());
    state.recordRejection(rejection());
    expect(recordedGateDefect(state, 'submit')).toEqual(ITEM);
    state.recordToolCall('submit', {});
    expect(recordedGateDefect(state, 'submit')).toBeNull();
    state.recordRejection({ ...rejection(), acceptedSubmitsBefore: 1 });
    expect(recordedGateDefect(state, 'submit')).toBeNull();
    state.recordRejection({ ...rejection(), acceptedSubmitsBefore: 1 });
    expect(recordedGateDefect(state, 'submit')).toBeNull();
    state.recordRejection({ ...rejection(), acceptedSubmitsBefore: 1 });
    expect(recordedGateDefect(state, 'submit')).toEqual(ITEM);
  });

  it('the shared submit loop persists the third rejection before throwing its typed stop', async () => {
    const schema = z.object({ entries: z.array(z.object({ id: z.string(), value: z.string() })) });
    type Payload = z.infer<typeof schema>;
    const payload: Payload = { entries: [{ id: 'carried', value: 'unchanged' }] };
    const context = { revise: { baseRecordId: 'base', basePayload: payload, failedList: [] } };
    const state = new DraftState<Payload>('independent-contract@1');
    const contract: StructuredContract<Payload, typeof context> = {
      id: 'independent-contract@1',
      activityType: 'independent',
      serverName: 'independent',
      submitTool: 'submit',
      schema,
      buildTools: () => ({
        state,
        sessionTools: {
          serverName: 'independent',
          tools: [
            {
              name: 'submit',
              description: 'submit',
              inputSchema: schema.shape,
              handler: () => Promise.resolve('accepted'),
            },
          ],
        },
      }),
      buildGateContext: () => Promise.resolve(context),
      gate: () => 'A carried entry is refused.',
      gateFindings: () => [
        {
          code: 'entry_refused',
          reason: 'A carried entry is refused.',
          items: [{ field: 'entries', key: 'id', id: 'carried' }],
        },
      ],
      render: () => [],
      scenarios: ['minimal'],
      nullPayload: () => payload,
      toOutput: (submitted) => ({
        shape: 'structured',
        summary: 'submitted',
        contractId: 'independent-contract@1',
        payload: submitted,
        documents: [],
      }),
      allowedTools: [],
      disallowedTools: [],
    };
    const store = createInMemoryStore();
    const at = new Date('2026-11-11T00:00:00Z');
    store.activityRecords.set('record', {
      id: 'record',
      changeRequestId: 'cr',
      phaseId: null,
      agentId: null,
      activityType: 'independent',
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr',
      startedAt: at,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const persister = new FakeArtifactPersister(store);
    const saved = vi.spyOn(persister, 'mergeOutputData');
    const session = composeContractSession({
      contract,
      activityRecordId: 'record',
      worktreePath: '/work',
      crDocsDir: '/work/_rogo/change-requests/CR-1',
      changeRequestId: 'cr',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      gateContext: context,
      persister,
      renderContext: {
        crNumber: 1,
        crSlug: 'test',
        crTitle: 'Test',
        degraded: false,
        today: '2026-11-11',
      },
    });
    const submit = session.sessionTools.tools.find((tool) => tool.name === 'submit');
    if (submit === undefined) throw new Error('missing submit tool');
    const toolContext = {
      callId: 'call',
      emitEvent: () => {
        /* no viewer in this fixture */
      },
      awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
    };
    await expect(submit.handler(payload, toolContext)).rejects.toMatchObject({
      name: 'CarriedItemRefusalError',
    });
    await expect(submit.handler(payload, toolContext)).rejects.toMatchObject({
      name: 'CarriedItemRefusalError',
    });
    await expect(submit.handler(payload, toolContext)).rejects.toBeInstanceOf(GateDefectError);
    expect(state.rejections()).toHaveLength(3);
    expect(saved).toHaveBeenCalledTimes(3);
    const restarted = new DraftState<Payload>('independent-contract@1');
    restarted.hydrate(store.activityRecords.get('record')?.outputData ?? null);
    expect(repeatedCarriedRefusal(restarted.rejections())).toEqual({
      code: 'entry_refused',
      field: 'entries',
      key: 'id',
      id: 'carried',
    });
    expect(repeatedCarriedRefusal(state.rejections())).toEqual({
      code: 'entry_refused',
      field: 'entries',
      key: 'id',
      id: 'carried',
    });
  });

  it('the SDK transport reports a typed defect stop before returning its tool error', async () => {
    const defect = new GateDefectError(ITEM);
    let call: ((args: Record<string, unknown>) => Promise<{ isError?: boolean }>) | undefined;
    const sdk = {
      tool: (_name: string, _description: string, _shape: unknown, handler: typeof call) => {
        call = handler;
        return {};
      },
      createSdkMcpServer: () => ({}),
    } as unknown as SdkToolHostModule;
    const stopped: GateDefectError[] = [];
    buildSdkMcpServers(
      sdk,
      {
        serverName: 'test',
        tools: [
          {
            name: 'submit',
            description: 'submit',
            inputSchema: { note: z.string() },
            handler: () => Promise.reject(defect),
          },
        ],
      },
      {
        emitEvent: () => {
          /* no viewer in this fixture */
        },
        awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
        onGateDefect: (error) => {
          stopped.push(error);
        },
      },
    );
    if (call === undefined) throw new Error('tool not mounted');
    const result = await call({ note: 'submitted' });
    expect(stopped).toEqual([defect]);
    expect(result.isError).toBe(true);
  });
});
