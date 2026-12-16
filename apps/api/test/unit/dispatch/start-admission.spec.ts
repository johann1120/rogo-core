// The start admission's decision (_plans/functional-areas/functional-area-hierarchy.md, 1.7, 1.8,
// 1.13 and 5.3), path by path: `admissionOf` (the switch's part, over `hold.ts`) and
// `decideAdmission` (the facts the adapter reads under its lock, placed in functional areas with
// today's code map). The lock, the claim and the HTTP refusals are
// `test/integration/start-admission.int.spec.ts`; the real lock on Postgres is
// `test/e2e/dispatch/start-admission.prisma.e2e.spec.ts`.

import { describe, expect, it } from 'vitest';
import { declaredAreasOf } from '../../../src/change-requests/infrastructure/data/prisma/PrismaPipelineFacts.js';
import { admissionOf } from '../../../src/dispatch/core/admission.js';
import type { StartedWork } from '../../../src/dispatch/core/facts/facts.js';
import type { HoldPermission } from '../../../src/dispatch/core/overlap/hold.js';
import {
  codeMapVersionOf,
  evidenceDigest,
  pairKeyOf,
} from '../../../src/dispatch/core/overlap-score/evidence.js';
import type { CapabilityMapEntry } from '../../../src/dispatch/core/ports/CapabilityMap.port.js';
import type { StoredOverlapScore } from '../../../src/dispatch/core/ports/OverlapScoreStore.port.js';
import type { ReleaseOptions } from '../../../src/dispatch/core/ports/StartAdmission.port.js';
import {
  type AdmissionRow,
  type AdmissionWorld,
  decideAdmission,
  decideRelease as decideReleaseCanonical,
} from '../../../src/dispatch/infrastructure/data/prisma/admission-decision.js';
import {
  areaTreeOf,
  type RepositoryAreaMap,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  areaTree,
  CODE_MAP,
  CODE_MAP_B,
  codeMap,
  crId,
  REPO,
  REPO_B,
} from '../../_helpers/dispatch.js';

// payments ⊃ refunds; ledger beside it; shared cuts across.
const TREE = areaTree([
  { id: 'payments' },
  { id: 'refunds', parent: 'payments' },
  { id: 'ledger' },
  { id: 'shared', crossCutting: true },
]);

function running(n: number, declared: string[], over: Partial<StartedWork> = {}): StartedWork {
  return {
    id: crId(n),
    repositoryId: REPO,
    declared,
    changed: [],
    startedAt: '2026-09-29T08:00:00.000Z',
    claimed: false,
    ...over,
  };
}

const decide = (
  declared: string[],
  started: StartedWork[],
  over: Partial<Parameters<typeof admissionOf>[0]> = {},
) =>
  admissionOf({
    candidate: { id: crId(99), repositoryId: REPO, declared },
    started,
    trees: new Map([[REPO, TREE]]),
    capabilities: [],
    permissions: [],
    acts: false,
    acknowledged: false,
    exempt: false,
    refOf: (id) => `CR-${String(Number(id.slice(-3)))}`,
    ...over,
  });

describe('admissionOf — the switch over the hold', () => {
  it('admits a draft that meets no started work, switched on or off', () => {
    expect(decide(['ledger'], [running(1, ['payments'])])).toEqual({ admitted: true });
    expect(decide(['ledger'], [running(1, ['payments'])], { acts: true })).toEqual({
      admitted: true,
    });
  });

  it('switched off, warns of every blocker with its reference and where they meet', () => {
    expect(decide(['refunds'], [running(1, ['payments']), running(2, ['refunds'])])).toEqual({
      admitted: false,
      code: 'OVERLAP_WARNING',
      reason: 'overlap',
      waitsFor: [
        { changeRequestId: crId(1), ref: 'CR-1', functionalAreas: ['refunds'] },
        { changeRequestId: crId(2), ref: 'CR-2', functionalAreas: ['refunds'] },
      ],
    });
  });

  it('switched off and acknowledged (start anyway), admits it', () => {
    expect(decide(['refunds'], [running(1, ['payments'])], { acknowledged: true })).toEqual({
      admitted: true,
    });
  });

  it('switched on, holds it whether or not a person acknowledged', () => {
    for (const acknowledged of [false, true]) {
      expect(decide(['payments'], [running(1, ['refunds'])], { acts: true, acknowledged })).toEqual(
        {
          admitted: false,
          code: 'OVERLAP_HELD',
          reason: 'overlap',
          waitsFor: [{ changeRequestId: crId(1), ref: 'CR-1', functionalAreas: ['payments'] }],
        },
      );
    }
  });

  it('switched on, a permission for the pair on the scope it has now lets it start', () => {
    const permission: HoldPermission = {
      earlierChangeRequestId: crId(1),
      laterChangeRequestId: crId(99),
      declaredAtGrant: ['refunds'],
      earlierDeclaredAtGrant: ['payments'],
      metAtGrant: ['refunds'],
    };
    expect(
      decide(['refunds'], [running(1, ['payments'])], { acts: true, permissions: [permission] }),
    ).toEqual({ admitted: true });
    // Its scope moved since the grant: the permission has lapsed.
    expect(
      decide(['refunds', 'ledger'], [running(1, ['payments'])], {
        acts: true,
        permissions: [permission],
      }),
    ).toMatchObject({ admitted: false, code: 'OVERLAP_HELD' });
  });

  it('exempt, admits a held one without asking the hold', () => {
    expect(decide(['payments'], [running(1, ['payments'])], { acts: true, exempt: true })).toEqual({
      admitted: true,
    });
  });

  it('a claimed draft is started work: the second of two overlapping starts is held', () => {
    expect(decide(['payments'], [running(1, ['payments'], { claimed: true })])).toMatchObject({
      admitted: false,
      code: 'OVERLAP_WARNING',
    });
  });

  it('a cross-cutting functional area holds nothing', () => {
    expect(decide(['shared'], [running(1, ['shared'])], { acts: true })).toEqual({
      admitted: true,
    });
  });

  it('a code map that cannot be trusted only warns a person, switched on or off; start anyway admits it', () => {
    const trees = new Map([[REPO, { ...TREE, invalid: true }]]);
    for (const acts of [false, true]) {
      expect(decide(['ledger'], [], { trees, acts })).toEqual({
        admitted: false,
        code: 'OVERLAP_WARNING',
        reason: 'code_map_invalid',
        waitsFor: [],
      });
      expect(decide(['ledger'], [], { trees, acts, acknowledged: true })).toEqual({
        admitted: true,
      });
    }
  });

  it('a code map that cannot be trusted and started work it meets: switched on, held whatever a person says', () => {
    const trees = new Map([[REPO, { ...TREE, invalid: true }]]);
    for (const acknowledged of [false, true]) {
      expect(
        decide(['ledger'], [running(1, ['ledger'])], { trees, acts: true, acknowledged }),
      ).toEqual({
        admitted: false,
        code: 'OVERLAP_HELD',
        reason: 'code_map_invalid',
        waitsFor: [{ changeRequestId: crId(1), ref: 'CR-1', functionalAreas: ['ledger'] }],
      });
    }
    // Switched off, the same is a warning start anyway admits.
    expect(decide(['ledger'], [running(1, ['ledger'])], { trees })).toMatchObject({
      code: 'OVERLAP_WARNING',
      reason: 'code_map_invalid',
    });
    expect(decide(['ledger'], [running(1, ['ledger'])], { trees, acknowledged: true })).toEqual({
      admitted: true,
    });
  });
});

// ── decideAdmission: the rows the adapter reads ────────────────────────────

// A central list with a hub: `src/wiring.ts` is ledger's, and on the hub list.
const CENTRAL: ReadonlyMap<string, string> = new Map([
  [
    '_rogo/functional-area-list.yaml',
    `functionalAreas:
  - id: payments
    name: Payments
    purpose: Money in.
  - id: refunds
    name: Refunds
    purpose: Money back.
    parent: payments
    formerly: [returns]
  - id: ledger
    name: Ledger
    purpose: The books.
hubs:
  - src/wiring.ts
`,
  ],
  ['src/_rogo/policy.yaml', 'functionalArea: ledger\n'],
  ['src/payments/_rogo/policy.yaml', 'functionalArea: payments\n'],
  ['src/wiring.ts', 'x'],
  ['src/books.ts', 'x'],
  ['src/payments/pay.ts', 'x'],
]);

function row(n: number, over: Partial<AdmissionRow> = {}): AdmissionRow {
  return {
    id: crId(n),
    number: n,
    repositoryId: REPO,
    status: 'implementation',
    startedBy: 'auth0|someone',
    startedAt: new Date('2026-09-29T08:00:00.000Z'),
    declaredAreas: [],
    changedFiles: [],
    ...over,
  };
}

async function maps(
  ...entries: [string, ReadonlyMap<string, string>][]
): Promise<Map<string, RepositoryAreaMap>> {
  const out = new Map<string, RepositoryAreaMap>();
  for (const [repositoryId, files] of entries)
    out.set(repositoryId, await codeMap(repositoryId, files));
  return out;
}

const OFF = { acknowledged: false, exempt: false };

// A design as the adapter reads it: the detailed design's areas, the high-level design's proposal.
function design(areas: string[], mapProposal: unknown[] = []) {
  return { detailed: { areas }, architect: { payload: { mapProposal } } };
}

describe('decideAdmission — started work as recorded, placed with today’s code map', () => {
  it('holds by what started work changed, not only what it declared', async () => {
    const world = {
      maps: await maps([REPO, CENTRAL]),
      capabilities: [],
      permissions: [],
      acts: false,
    };
    const candidate = { id: crId(99), repositoryId: REPO, declaredAreas: ['payments'] };
    // Declared ledger, changed a payments file: payments meets.
    const admission = decideAdmission(
      candidate,
      [row(1, { declaredAreas: ['ledger'], changedFiles: ['src/payments/pay.ts'] })],
      world,
      OFF,
    );
    expect(admission).toEqual({
      admitted: false,
      code: 'OVERLAP_WARNING',
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), ref: 'CR-1', functionalAreas: ['payments'] }],
    });
  });

  it('a change reached only through hub files holds nothing; one beyond them does', async () => {
    const world = {
      maps: await maps([REPO, CENTRAL]),
      capabilities: [],
      permissions: [],
      acts: true,
    };
    const candidate = { id: crId(99), repositoryId: REPO, declaredAreas: ['ledger'] };
    const hubOnly = row(1, { declaredAreas: ['refunds'], changedFiles: ['src/wiring.ts'] });
    expect(decideAdmission(candidate, [hubOnly], world, OFF)).toEqual({ admitted: true });
    const beyond = row(1, {
      declaredAreas: ['refunds'],
      changedFiles: ['src/wiring.ts', 'src/books.ts'],
    });
    expect(decideAdmission(candidate, [beyond], world, OFF)).toMatchObject({
      admitted: false,
      code: 'OVERLAP_HELD',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['ledger'] }],
    });
  });

  it('a former id is read as what it became; a claimed draft and a completed one count', async () => {
    const world = {
      maps: await maps([REPO, CENTRAL]),
      capabilities: [],
      permissions: [],
      acts: false,
    };
    const candidate = { id: crId(99), repositoryId: REPO, declaredAreas: ['returns'] };
    const claimed = row(1, { status: 'draft', startedAt: null, declaredAreas: ['payments'] });
    const completed = row(2, { status: 'completed', declaredAreas: ['refunds'] });
    expect(decideAdmission(candidate, [claimed, completed], world, OFF)).toMatchObject({
      admitted: false,
      waitsFor: [
        { changeRequestId: crId(1), ref: 'CR-1', functionalAreas: ['returns'] },
        { changeRequestId: crId(2), ref: 'CR-2', functionalAreas: ['returns'] },
      ],
    });
  });

  it('never waits for itself', async () => {
    const world = {
      maps: await maps([REPO, CODE_MAP]),
      capabilities: [],
      permissions: [],
      acts: true,
    };
    const candidate = { id: crId(1), repositoryId: REPO, declaredAreas: ['payments'] };
    expect(
      decideAdmission(
        candidate,
        [row(1, { status: 'draft', declaredAreas: ['payments'] })],
        world,
        OFF,
      ),
    ).toEqual({ admitted: true });
  });

  it('across two repositories, capabilities never impose an overlap hold', async () => {
    const money: CapabilityMapEntry = {
      id: '00000000-0000-4000-8000-00000000ca01',
      name: 'Money',
      members: [
        { repositoryId: REPO, functionalAreaId: 'payments' },
        { repositoryId: REPO_B, functionalAreaId: 'billing' },
      ],
    };
    const base = {
      maps: await maps([REPO, CODE_MAP], [REPO_B, CODE_MAP_B]),
      permissions: [],
      acts: false,
    };
    const candidate = { id: crId(99), repositoryId: REPO, declaredAreas: ['refunds'] };
    const other = row(1, { repositoryId: REPO_B, declaredAreas: ['billing'] });
    expect(decideAdmission(candidate, [other], { ...base, capabilities: [] }, OFF)).toEqual({
      admitted: true,
    });
    expect(decideAdmission(candidate, [other], { ...base, capabilities: [money] }, OFF)).toEqual({
      admitted: true,
    });
  });
  // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas": where a detailed design lands
  // holds like a declaration — the started work's and the candidate's own — and a new id the map
  // does not have yet reads as its parent from the high-level design's map proposal.
  it('holds by where a detailed design lands, a new area read as its parent', async () => {
    const world = {
      maps: await maps([REPO, CENTRAL]),
      capabilities: [],
      permissions: [],
      acts: false,
    };
    const candidate = { id: crId(99), repositoryId: REPO, declaredAreas: ['payments'] };
    expect(
      decideAdmission(
        candidate,
        [row(1, { declaredAreas: ['ledger'], design: design(['refunds']) })],
        world,
        OFF,
      ),
    ).toMatchObject({
      admitted: false,
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['payments'] }],
    });
    // `wallet` is new: under payments in the proposal, so it meets payments.
    expect(
      decideAdmission(
        {
          ...candidate,
          declaredAreas: ['ledger'],
          design: design(
            ['wallet'],
            [{ kind: 'add', functionalArea: 'wallet', parent: 'payments' }],
          ),
        },
        [row(1, { declaredAreas: ['refunds'] })],
        world,
        OFF,
      ),
    ).toMatchObject({
      admitted: false,
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['payments'] }],
    });
    // The same, from the design's functional area list (15-functional-domain-gates): a new entry
    // names its parent there, where a design from before 15 named it in `mapProposal`.
    expect(
      decideAdmission(
        {
          ...candidate,
          declaredAreas: ['ledger'],
          design: {
            detailed: { areas: ['wallet'] },
            architect: {
              payload: {
                mapProposal: [],
                functionalAreas: [
                  { status: 'new', functionalAreaId: 'wallet', parent: 'payments' },
                ],
              },
            },
          },
        },
        [row(1, { declaredAreas: ['refunds'] })],
        world,
        OFF,
      ),
    ).toMatchObject({
      admitted: false,
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['payments'] }],
    });
    // No design: nothing beyond what it declared.
    expect(decideAdmission(candidate, [row(1, { declaredAreas: ['ledger'] })], world, OFF)).toEqual(
      { admitted: true },
    );
  });

  // `metadata.areas` is the functional area list's projection (15): a new entry is in no map yet
  // and counts as its parent — or itself, a new root.
  it('reads a new functional area on the projection as its parent', () => {
    expect(
      declaredAreasOf({
        areas: [
          { area: 'ledger', role: 'primary', status: 'existing' },
          { area: 'wallet', role: 'touched', status: 'new', parent: 'payments' },
          { area: 'treasury', role: 'touched', status: 'new' },
          { area: 'unmapped', role: 'touched', status: 'existing' },
        ],
      }),
    ).toEqual(['ledger', 'payments', 'treasury']);
  });
});

// ── the stop point (_plans/mvp-rework/10-cr-orchestration.md, "Admission") ───────────────────

const ARRIVAL = { generation: 0, epoch: 1, parkId: 'stop-arrival' };
function decideRelease(
  candidate: Parameters<typeof decideReleaseCanonical>[0],
  started: Parameters<typeof decideReleaseCanonical>[1],
  context: Parameters<typeof decideReleaseCanonical>[2],
  options: Omit<
    Pick<ReleaseOptions, 'acknowledged' | 'command' | 'maxImplementing' | 'arrival' | 'resend'>,
    'arrival'
  > & { arrival?: ReleaseOptions['arrival'] },
) {
  return decideReleaseCanonical(candidate, started, context, { arrival: ARRIVAL, ...options });
}

const STOPPED = new Date('2026-10-18T10:00:00.000Z');

async function world(acts = false) {
  return { maps: await maps([REPO, CENTRAL]), capabilities: [], permissions: [], acts };
}

// Designing: started with a stop, not released.
function designing(n: number, declaredAreas: string[]): AdmissionRow {
  return row(n, {
    status: 'design',
    declaredAreas,
    stopAfter: 'detailed_design',
    releasedAt: null,
  });
}

// Released from its stop: implementing.
function released(n: number, declaredAreas: string[]): AdmissionRow {
  return row(n, { declaredAreas, stopAfter: 'detailed_design', releasedAt: STOPPED });
}

describe('decideAdmission and decideRelease — the stop point', () => {
  const waiting = {
    id: crId(99),
    repositoryId: REPO,
    declaredAreas: ['payments'],
    stop: { arrival: ARRIVAL, passed: false, claimed: false },
  };

  it('a designing change request holds nothing: a start beside it is admitted', async () => {
    const candidate = { id: crId(99), repositoryId: REPO, declaredAreas: ['payments'] };
    expect(decideAdmission(candidate, [designing(1, ['payments'])], await world(), OFF)).toEqual({
      admitted: true,
    });
    // Released, it is implementing work: it holds.
    expect(
      decideAdmission(candidate, [released(1, ['payments'])], await world(), OFF),
    ).toMatchObject({
      admitted: false,
      code: 'OVERLAP_WARNING',
    });
  });

  it('releases one waiting at its stop beside designing work, and holds it against implementing work, by the switch', async () => {
    expect(
      decideRelease(waiting, [designing(1, ['payments'])], await world(true), {
        acknowledged: false,
      }),
    ).toEqual({ admitted: true });
    const implementing = [row(1, { declaredAreas: ['refunds'] })];
    expect(
      decideRelease(waiting, implementing, await world(true), { acknowledged: true }),
    ).toMatchObject({
      admitted: false,
      code: 'OVERLAP_HELD',
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['payments'] }],
    });
    expect(
      decideRelease(waiting, implementing, await world(false), { acknowledged: false }),
    ).toMatchObject({ admitted: false, code: 'OVERLAP_WARNING' });
    // Switched off, a person may release it anyway.
    expect(
      decideRelease(waiting, implementing, await world(false), { acknowledged: true }),
    ).toEqual({ admitted: true });
  });

  it('a person’s release (a command) is never refused by a hold: admitted with what held it', async () => {
    const implementing = [row(1, { declaredAreas: ['refunds'] })];
    for (const acts of [true, false]) {
      expect(
        decideRelease(waiting, implementing, await world(acts), {
          acknowledged: false,
          command: true,
        }),
      ).toEqual({
        admitted: true,
        heldBy: [{ changeRequestId: crId(1), ref: 'CR-1', functionalAreas: ['payments'] }],
      });
    }
    // Nothing held it: no `heldBy`.
    expect(
      decideRelease(waiting, [], await world(true), { acknowledged: false, command: true }),
    ).toEqual({ admitted: true });
  });

  it('refuses one not waiting at its stop, and one whose release is claimed already', async () => {
    expect(
      decideRelease(
        { ...waiting, stop: { arrival: null, passed: false, claimed: false } },
        [],
        await world(),
        { acknowledged: false },
      ),
    ).toEqual({ admitted: false, code: 'NOT_AT_STOP_POINT', reason: null, waitsFor: [] });
    expect(
      decideRelease({ ...waiting, stop: { ...waiting.stop, claimed: true } }, [], await world(), {
        acknowledged: false,
      }),
    ).toEqual({ admitted: false, code: 'ALREADY_RELEASED', reason: null, waitsFor: [] });
  });

  it('fences generation, epoch and park identity; only an exact claimed resend is reused', async () => {
    for (const arrival of [
      { ...ARRIVAL, generation: 1 },
      { ...ARRIVAL, epoch: 2 },
      { ...ARRIVAL, parkId: 'later-stop' },
    ]) {
      expect(
        decideRelease(waiting, [], await world(), { acknowledged: false, arrival }),
      ).toMatchObject({ admitted: false, code: 'NOT_AT_STOP_POINT' });
    }
    const claimed = { ...waiting, stop: { ...waiting.stop, claimed: true } };
    expect(
      decideRelease(claimed, [], await world(), { acknowledged: false, resend: true }),
    ).toEqual({ admitted: true, reused: true });
    expect(
      decideRelease(claimed, [], await world(), {
        acknowledged: true,
        resend: true,
        arrival: { ...ARRIVAL, epoch: 2 },
      }),
    ).toMatchObject({ admitted: false, code: 'NOT_AT_STOP_POINT' });
    expect(
      decideRelease({ ...waiting, stop: { ...waiting.stop, passed: true } }, [], await world(), {
        acknowledged: false,
        resend: true,
      }),
    ).toMatchObject({ admitted: false, code: 'ALREADY_RELEASED' });
  });

  it('the Dispatcher’s cap counts the repository’s implementing work, a completed unmerged one too; a person’s release is not capped', async () => {
    // Disjoint areas: no hold, only the cap.
    const ledger = { ...waiting, declaredAreas: ['ledger'] };
    const unmerged = row(1, { status: 'completed', declaredAreas: ['payments'] });
    expect(
      decideRelease(ledger, [unmerged], await world(true), {
        acknowledged: false,
        maxImplementing: 1,
      }),
    ).toEqual({
      admitted: false,
      code: 'IMPLEMENTATION_CAP',
      reason: null,
      waitsFor: [],
    });
    expect(
      decideRelease(ledger, [unmerged], await world(true), {
        acknowledged: false,
        maxImplementing: 2,
      }),
    ).toEqual({
      admitted: true,
    });
    // 0: no cap beyond the hold; a designing one never counts; another repository's never.
    expect(
      decideRelease(ledger, [unmerged], await world(true), {
        acknowledged: false,
        maxImplementing: 0,
      }),
    ).toEqual({
      admitted: true,
    });
    expect(
      decideRelease(
        ledger,
        [designing(2, ['payments']), row(3, { repositoryId: REPO_B, declaredAreas: [] })],
        await world(true),
        { acknowledged: false, maxImplementing: 1 },
      ),
    ).toEqual({ admitted: true });
    // A person's release passes no cap.
    expect(decideRelease(ledger, [unmerged], await world(true), { acknowledged: false })).toEqual({
      admitted: true,
    });
  });
});

async function degreeWorld(): Promise<
  AdmissionWorld & { decision: 'degree'; scores: StoredOverlapScore[] }
> {
  return {
    ...(await world(true)),
    decision: 'degree' as const,
    scores: [] as StoredOverlapScore[],
  };
}
const identity = (id: string) => ({
  changeRequestId: id,
  designVersion: 'design-1',
  headSha: `head-${id}`,
  baseSha: 'base-1',
});
const candidate = () => ({
  id: crId(99),
  repositoryId: REPO,
  declaredAreas: ['payments'],
  station: 'plan_review' as const,
  state: 'paused' as const,
  overlapIdentity: identity(crId(99)),
  stop: { arrival: ARRIVAL, passed: false, claimed: false },
});
const other = (n: number, over: Partial<AdmissionRow> = {}) =>
  row(n, { station: 'build', state: 'moving', overlapIdentity: identity(crId(n)), ...over });
async function scored(
  degree: import('../../../src/dispatch/core/ports/OverlapScoreStore.port.js').OverlapDegree,
  peer = other(1),
) {
  const input = await degreeWorld();
  const cr = candidate();
  const map = input.maps.get(REPO);
  if (map === undefined || peer.overlapIdentity === undefined)
    throw new Error('test map or identity missing');
  input.scores.push({
    id: 'score-1',
    customerId: 'customer-1',
    repositoryId: REPO,
    pairKey: pairKeyOf(cr.id, peer.id),
    leftChangeRequestId: cr.id,
    rightChangeRequestId: peer.id,
    evidenceDigest: evidenceDigest({
      left: cr.overlapIdentity,
      right: peer.overlapIdentity,
      codeMapVersion: codeMapVersionOf(areaTreeOf(map)),
    }),
    degree,
    reason: 'both alter the same contract',
    askId: 'ask-1',
    createdAt: STOPPED,
    outcome: null,
  });
  return { input, cr, peer };
}

// The degree path reads the same immutable evidence identities as the pure decision. The legacy
// world above remains a hold world, so its kept expectations are checked independently.
describe('release admission by overlap degree', () => {
  it('nothing in flight beside it: admitted, no score asked', async () => {
    const { input, cr } = await scored(4);
    input.scores = [];
    expect(decideRelease(cr, [], input, { acknowledged: false })).toEqual({ admitted: true });
  });

  it('no functional area or file in common with what is in flight: admitted', async () => {
    const { input, cr, peer } = await scored(4, other(1, { declaredAreas: ['payments'] }));
    cr.declaredAreas = ['ledger'];
    input.scores = [];
    expect(decideRelease(cr, [peer], input, { acknowledged: false })).toEqual({ admitted: true });
  });

  it('a conflict above the allowance is refused with its detail; a person or Start anyway admits it', async () => {
    const input = await degreeWorld();
    const cr = candidate();
    // Two running beside it: allowance 1; a functional area in common is a 2.
    const peers = [
      other(1, { declaredAreas: ['payments'] }),
      other(2, { declaredAreas: ['payments'] }),
    ];
    expect(decideRelease(cr, peers, input, { acknowledged: false })).toMatchObject({
      admitted: false,
      code: 'OVERLAP_DEGREE',
      detail: { degree: 2, allowance: 1 },
    });
    expect(decideRelease(cr, peers, input, { acknowledged: false, command: true })).toEqual({
      admitted: true,
    });
    expect(decideRelease(cr, peers, input, { acknowledged: true })).toEqual({ admitted: true });
  });

  it('a live permission for the pair admits it', async () => {
    const input = await degreeWorld();
    const cr = candidate();
    const peers = [
      other(1, { declaredAreas: ['payments'] }),
      other(2, { declaredAreas: ['payments'] }),
    ];
    input.permissions = peers.map((peer) => ({
      earlierChangeRequestId: peer.id,
      laterChangeRequestId: cr.id,
      earlierDeclaredAtGrant: ['payments'],
      declaredAtGrant: ['payments'],
      metAtGrant: ['payments'],
    }));
    expect(decideRelease(cr, peers, input, { acknowledged: false })).toEqual({ admitted: true });
  });

  it('counts waiting and done code for overlap, freeing their capacity', async () => {
    for (const over of [
      { state: 'yours' as const },
      { state: 'stuck' as const },
      { station: 'final_review' as const },
      { station: 'done' as const, state: 'done' as const },
    ]) {
      const { input, cr, peer } = await scored(4, other(1, over));
      expect(decideRelease(cr, [peer], input, { acknowledged: false, maxImplementing: 1 })).toEqual(
        { admitted: true },
      );
    }
  });

  it('keeps cap zero unlimited and refuses new work over a positive cap', async () => {
    const { input, cr, peer } = await scored(1);
    expect(
      decideRelease(cr, [peer], input, { acknowledged: false, maxImplementing: 1 }),
    ).toMatchObject({ admitted: false, code: 'IMPLEMENTATION_CAP' });
    expect(decideRelease(cr, [peer], input, { acknowledged: false, maxImplementing: 0 })).toEqual({
      admitted: true,
    });
  });

  it('waits for a completed predecessor merge and refuses stepped-in work', async () => {
    const { input, cr, peer } = await scored(
      1,
      other(1, { status: 'completed', station: 'done', state: 'done' }),
    );
    expect(
      decideRelease({ ...cr, predecessors: [peer.id] }, [peer], input, {
        acknowledged: true,
        command: true,
      }),
    ).toMatchObject({ admitted: false, code: 'PREDECESSOR_WAIT' });
    expect(
      decideRelease(
        { ...cr, predecessors: [peer.id] },
        [{ ...peer, status: 'draft', startedBy: null, implementing: false }],
        input,
        { acknowledged: true, command: true },
      ),
    ).toMatchObject({ admitted: false, code: 'PREDECESSOR_WAIT' });
    expect(
      decideRelease({ ...cr, stepped: true }, [], input, { acknowledged: true, command: true }),
    ).toMatchObject({ admitted: false, code: 'STEPPED_IN' });
  });

  it('waits for an earlier work item with no change request yet, whoever releases it', async () => {
    const { input, cr } = await scored(1);
    expect(
      decideRelease({ ...cr, waitsOnWorkItems: ['wi-4'] }, [], input, {
        acknowledged: true,
        command: true,
      }),
    ).toEqual({ admitted: false, code: 'PREDECESSOR_WAIT', reason: null, waitsFor: [] });
    expect(
      decideRelease({ ...cr, waitsOnWorkItems: [] }, [], input, { acknowledged: false }),
    ).toMatchObject({ admitted: true });
  });
});
