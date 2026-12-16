// `cr:test` as the bench drives it (post-deploy-bench B.1, 0.4, 2.2), characterized: its flags and
// the combinations it refuses (exit 2), where each activity is pinned and at which scope — this CR
// alone — with the per-activity handoff's precedence, the verdict a run ended early on purpose
// prints after cancelling its own CR, and the typed cause a blocked CR's failure carries.

import { describe, expect, it } from 'vitest';
import {
  agentFlagsOf,
  argsRefusal,
  EXIT,
  parseCrTestArgs,
} from '../../../../scripts/cr-test/args.js';
import {
  type ActivityRow,
  type AgentRow,
  AgentUnavailableError,
  changeRequestScope,
  headlessAgentNamed,
  type PinTargets,
  pinTargetFor,
} from '../../../../scripts/cr-test/pins.js';
import { blockedCauseOf, endEarly } from '../../../../scripts/cr-test/verdict.js';

function refusal(argv: string[]): string | null {
  return argsRefusal(parseCrTestArgs(argv));
}

describe('cr:test flags', () => {
  it('the flags today, a `--` from pnpm dropped', () => {
    const values = parseCrTestArgs([
      '--',
      '--scenario',
      'r/x',
      '--repo',
      'r',
      '--from',
      'design_triage',
      '--no-drift',
      '--seed',
      '--stop-after',
      'detailed_design',
      '--repin',
      'a',
      '--repin',
      'b',
      '--producer',
      'p',
      '--reviewer',
      'q',
    ]);
    expect(values).toMatchObject({
      scenario: 'r/x',
      from: 'design_triage',
      'no-drift': true,
      seed: true,
      repin: ['a', 'b'],
      producer: 'p',
    });
    expect(argsRefusal(values)).toBeNull();
    expect(parseCrTestArgs(['--list']).list).toBe(true);
    expect(() => parseCrTestArgs(['--nope'])).toThrow();
  });

  it('refused before the run, exit 2: a stop point there is not, a stop without a seed, --until with --from', () => {
    expect(refusal(['--from', 'x', '--stop-after', 'plan'])).toBe(
      '--stop-after takes detailed_design, the one stop point there is — not plan',
    );
    expect(refusal(['--stop-after', 'detailed_design'])).toBe(
      '--stop-after needs --from: only a seeded start is given a stop',
    );
    expect(refusal(['--until', 'design_triage', '--from', 'x'])).toBe(
      '--until captures a seed from a fresh run: it does not take --from',
    );
    expect(EXIT).toEqual({ pass: 0, fail: 1, refused: 2 });
  });

  it('the bench’s own: --agent <activity>=<agent> (repeatable) and --bench-run <id>', () => {
    expect(
      refusal([
        '--agent',
        'detailed_design=d',
        '--agent',
        'solution_architect=s',
        '--bench-run',
        'bench-1',
      ]),
    ).toBeNull();
    expect(agentFlagsOf(['detailed_design=d'])).toEqual({
      agents: new Map([['detailed_design', 'd']]),
    });
    expect(refusal(['--agent', 'detailed_design'])).toBe(
      '--agent takes <activity>=<agent>, not detailed_design',
    );
    expect(refusal(['--agent', 'a=b', '--agent', 'a=c'])).toBe('--agent names a twice');
    expect(refusal(['--bench-run', '../x'])).toMatch(/--bench-run takes a run id/);
  });
});

const agent = (name: string, change: Partial<AgentRow> = {}): AgentRow => ({
  id: `id-${name}`,
  name,
  type: 'model',
  isActive: true,
  mode: 'headless',
  ...change,
});
const activity = (activityType: string, role = 'producer'): ActivityRow => ({
  activityType,
  mode: 'agent',
  role,
  isActive: true,
});

function targets(change: Partial<PinTargets> = {}): PinTargets {
  return {
    producer: agent('producer'),
    reviewer: agent('reviewer'),
    human: agent('human', { type: 'human', mode: null }),
    scripted: [],
    repin: [],
    runAgents: new Map(),
    byActivity: new Map(),
    levelEscalating: new Set(),
    ...change,
  };
}

describe('cr:test pins — precedence, at the change request’s scope', () => {
  const interactive = agent('editor', { mode: 'user_session' });
  const headless = agent('rig-headless');
  const inert = agent('null', { type: 'null', mode: null });

  it('every pin is written at this CR’s scope alone', () => {
    expect(changeRequestScope('cr-1')).toEqual({ scopeLevel: 'change_request', scopeId: 'cr-1' });
  });

  it('1. a scripted verdict goes to the human agent, over everything', () => {
    const t = targets({
      scripted: ['cr_reviewer'],
      runAgents: new Map([['cr_reviewer', agent('x')]]),
    });
    expect(pinTargetFor(activity('cr_reviewer'), headless, t)?.name).toBe('human');
  });

  it('2. the run’s --agent beats 3. the scenario’s agents, and both wake an inert or headless step', () => {
    const t = targets({
      runAgents: new Map([['solution_architect', agent('profile-sa')]]),
      byActivity: new Map([
        ['solution_architect', agent('scenario-sa')],
        ['refutation', agent('scenario-ref')],
      ]),
    });
    expect(pinTargetFor(activity('solution_architect'), headless, t)?.name).toBe('profile-sa');
    expect(pinTargetFor(activity('refutation', 'reviewer'), inert, t)?.name).toBe('scenario-ref');
  });

  it('4. already headless is left alone unless repinned or escalated by a level-keyed row', () => {
    expect(pinTargetFor(activity('design_triage'), headless, targets())).toBeNull();
    expect(
      pinTargetFor(activity('design_triage'), headless, targets({ repin: ['design_triage'] }))
        ?.name,
    ).toBe('producer');
    expect(
      pinTargetFor(
        activity('solution_architect'),
        headless,
        targets({ levelEscalating: new Set(['solution_architect']) }),
      )?.name,
    ).toBe('producer');
  });

  it('5. an inert step stays inert unless repinned; 6. otherwise the role pair', () => {
    expect(pinTargetFor(activity('refutation', 'reviewer'), inert, targets())).toBeNull();
    expect(
      pinTargetFor(activity('refutation', 'reviewer'), inert, targets({ repin: ['refutation'] }))
        ?.name,
    ).toBe('reviewer');
    expect(pinTargetFor(activity('solution_architect'), interactive, targets())?.name).toBe(
      'producer',
    );
    expect(
      pinTargetFor(activity('design_review_l1', 'reviewer'), interactive, targets())?.name,
    ).toBe('reviewer');
  });

  it('a named agent this stack cannot run is typed, naming the flag and the step', () => {
    const agents = [
      agent('ok'),
      agent('off', { isActive: false }),
      agent('chat', { mode: 'auto_session' }),
    ];
    expect(headlessAgentNamed(agents, 'ok', '--producer').name).toBe('ok');
    for (const [name, why] of [
      ['ghost', 'does not exist'],
      ['off', 'is inactive'],
      ['chat', 'does not run headless'],
    ] as const) {
      try {
        headlessAgentNamed(agents, name, '--agent detailed_design', 'detailed_design');
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(AgentUnavailableError);
        expect(error).toMatchObject({
          field: '--agent detailed_design',
          activity: 'detailed_design',
        });
        expect((error as Error).message).toContain(why);
      }
    }
  });
});

describe('cr:test ends early — the CR cancelled first, then the verdict', () => {
  it('--stop-after: STOPPED, exit 0, after the cancel', async () => {
    const order: string[] = [];
    const { payload, code } = await endEarly(
      {
        kind: 'stop',
        scenario: 'r/x',
        crNumber: 21,
        crId: 'c-1',
        stopAfter: 'detailed_design',
        benchRun: 'bench-1',
      },
      () => {
        order.push('cancel');
        return Promise.resolve(true);
      },
    );
    order.push('verdict');
    expect(order).toEqual(['cancel', 'verdict']);
    expect(code).toBe(0);
    expect(payload).toEqual({
      verdict: 'STOPPED',
      scenario: 'r/x',
      crNumber: 21,
      crId: 'c-1',
      stopAfter: 'detailed_design',
      cancelled: true,
      benchRun: 'bench-1',
    });
  });

  it('--until: CAPTURED when the seed was written or kept; else FAIL, typed, exit 1', async () => {
    const until = {
      kind: 'until' as const,
      scenario: 'r/x',
      crNumber: 3,
      crId: 'c',
      until: 'design_triage',
      seedName: 'x',
    };
    const kept = await endEarly(
      { ...until, seeds: { written: [], kept: ['design_triage'], rejected: [] } },
      () => Promise.resolve(true),
    );
    expect(kept).toMatchObject({ code: 0, payload: { verdict: 'CAPTURED', cancelled: true } });
    const refused = await endEarly(
      { ...until, seeds: { written: [], kept: [], rejected: ['design_triage'] } },
      () => Promise.resolve(false),
    );
    expect(refused).toMatchObject({
      code: 1,
      payload: {
        verdict: 'FAIL',
        reason: 'the seed x@design_triage was not written',
        cause: 'seed_refused',
        step: 'design_triage',
        cancelled: false,
      },
    });
    const never = await endEarly({ ...until, seeds: { written: [], kept: [], rejected: [] } }, () =>
      Promise.resolve(true),
    );
    expect(never.payload['cause']).toBe('infrastructure');
  });
});

describe('cr:test’s typed cause of a blocked CR', () => {
  it('the failed records’ classes, the dominant one and its step', () => {
    expect(
      blockedCauseOf(
        [
          { activityType: 'solution_architect', status: 'success' },
          {
            activityType: 'design_review_l2',
            status: 'failed',
            failureClass: { kind: 'model', source: 'ceiling', detail: 'max_turns' },
          },
          {
            activityType: 'detailed_design',
            status: 'failed',
            failureClass: { kind: 'infrastructure', source: 'provider_error', detail: 'exhausted' },
          },
        ],
        false,
      ),
    ).toEqual({ cause: 'subscription_unavailable', step: 'detailed_design' });
  });

  it('a gate out of cycles with nothing failed is the change’s; an unclassed failure is untyped', () => {
    expect(blockedCauseOf([], true)).toEqual({ cause: 'regression' });
    expect(blockedCauseOf([], false)).toBeUndefined();
    expect(blockedCauseOf([{ activityType: 'x', status: 'failed' }], false)).toBeUndefined();
  });
});
