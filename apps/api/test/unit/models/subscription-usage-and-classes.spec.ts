// What a Claude run says about its plan, and what the gate makes of it
// (_plans/subscription-fallback/design.md, D5, D7; Phase 3): the error-class map, the
// `rate_limit_event` fold, overage (Q12), percent left, the cooldown durations, and the link
// choice's every skip reason.

import { describe, expect, it } from 'vitest';
import { claudeFailure } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/error-class.js';
import { planUsageOf } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/plan-usage.js';
import {
  type ChainLink,
  chooseLinks,
} from '../../../src/models/core/domain/subscriptions/choose-link.js';
import {
  cooldownFor,
  EXHAUSTED_UNKNOWN_RESET_MS,
  NEEDS_LOGIN_MS,
  overageCooldown,
  RATE_LIMITED_MS,
  UNAVAILABLE_MS,
} from '../../../src/models/core/domain/subscriptions/cooldown.js';
import {
  DEFAULT_SUBSCRIPTION,
  type SubscriptionRecord,
  type UsageSnapshot,
} from '../../../src/models/core/domain/subscriptions/subscription.js';
import { percentLeft } from '../../../src/models/core/domain/subscriptions/usage.js';
import {
  OVERAGE_RESETS_AT,
  RESETS_AT,
  SEVEN_DAY_RESETS_AT,
  unifiedWindows,
} from '../../_helpers/claude-sdk-streams.js';

const NOW = new Date('2026-10-03T05:00:00.000Z');
const MODEL = 'claude-sonnet-5-5';
const at = (epochSeconds: number): Date => new Date(epochSeconds * 1000);

describe("Claude's error classes", () => {
  it('a used-up plan window is exhausted, until the reset the rejection named', () => {
    const rejected = { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESETS_AT };
    expect(
      claudeFailure(
        new Error('Claude Code run failed: success'),
        { assistantError: 'rate_limit', rejected },
        MODEL,
      ),
    ).toEqual({ errorClass: 'exhausted', resetsAt: at(RESETS_AT) });
  });

  it('a per-model weekly window cools that model only', () => {
    const rejected = {
      status: 'rejected',
      rateLimitType: 'seven_day_opus',
      resetsAt: SEVEN_DAY_RESETS_AT,
    };
    expect(
      claudeFailure(new Error('x'), { assistantError: 'rate_limit', rejected }, 'claude-opus-5-5'),
    ).toEqual({
      errorClass: 'exhausted',
      resetsAt: at(SEVEN_DAY_RESETS_AT),
      model: 'claude-opus-5-5',
    });
  });

  it("the plan's own words say exhausted without a rejection event; a bare 429 is a rate limit", () => {
    expect(
      claudeFailure(
        new Error('x'),
        { assistantError: 'rate_limit', assistantText: "You've hit your limit · resets 3pm" },
        MODEL,
      ),
    ).toEqual({ errorClass: 'exhausted' });
    expect(
      claudeFailure(
        new Error('x'),
        { assistantError: 'rate_limit', assistantText: 'API Error: 429' },
        MODEL,
      ),
    ).toEqual({ errorClass: 'rate_limited' });
    expect(claudeFailure(new Error('x'), { assistantError: 'billing_error' }, MODEL)).toEqual({
      errorClass: 'exhausted',
    });
  });

  it('login, server, request and process failures each have their class', () => {
    for (const flagged of [
      'authentication_failed',
      'oauth_org_not_allowed',
      'account_on_hold',
      'verification_required',
    ]) {
      expect(claudeFailure(new Error('x'), { assistantError: flagged }, MODEL).errorClass).toBe(
        'auth',
      );
    }
    for (const flagged of ['overloaded', 'server_error']) {
      expect(claudeFailure(new Error('x'), { assistantError: flagged }, MODEL).errorClass).toBe(
        'server_error',
      );
    }
    for (const flagged of ['invalid_request', 'model_not_found', 'max_output_tokens']) {
      expect(claudeFailure(new Error('x'), { assistantError: flagged }, MODEL).errorClass).toBe(
        'bad_request',
      );
    }
    expect(
      claudeFailure(new Error('Claude Code process exited with code 1'), {}, MODEL).errorClass,
    ).toBe('unreachable');
    expect(
      claudeFailure(new Error('Failed to spawn Claude Code process: ENOENT'), {}, MODEL).errorClass,
    ).toBe('unreachable');
    expect(
      claudeFailure(
        new Error(
          'authMode="subscription" requires CLAUDE_CODE_OAUTH_TOKEN, but it is not set in the API environment.',
        ),
        {},
        MODEL,
      ).errorClass,
    ).toBe('auth');
    expect(
      claudeFailure(new Error('Claude Code run failed: error_during_execution'), {}, MODEL)
        .errorClass,
    ).toBe('unknown');
  });
});

describe("Claude's rate_limit_event as a usage snapshot", () => {
  it('reads the windows as percent used, with their resets', () => {
    const usage = planUsageOf(
      {
        status: 'allowed',
        resetsAt: RESETS_AT,
        rateLimitType: 'five_hour',
        overageStatus: 'allowed',
        overageResetsAt: OVERAGE_RESETS_AT,
        isUsingOverage: false,
        unifiedWindows: unifiedWindows(0.12, 0.71),
      },
      MODEL,
      NOW,
      false,
    );
    expect(usage).toEqual({
      windows: [
        { name: 'five_hour', usedPercent: 12, resetsAt: at(RESETS_AT) },
        { name: 'seven_day', usedPercent: 71, resetsAt: at(SEVEN_DAY_RESETS_AT) },
      ],
      source: 'rate_limit_event',
      observedAt: NOW,
      // Extra usage switched on and unused is not overage.
      overage: false,
    });
  });

  it('counts overage in use (Q12), and keeps it once seen in the run', () => {
    const inUse = planUsageOf(
      {
        status: 'rejected',
        rateLimitType: 'five_hour',
        overageStatus: 'allowed',
        isUsingOverage: true,
      },
      MODEL,
      NOW,
      false,
    );
    expect(inUse.overage).toBe(true);
    expect(planUsageOf({ status: 'allowed', overageInUse: true }, MODEL, NOW, false).overage).toBe(
      true,
    );
    expect(
      planUsageOf({ status: 'rejected', rateLimitType: 'overage' }, MODEL, NOW, false).overage,
    ).toBe(true);
    expect(planUsageOf({ status: 'allowed' }, MODEL, NOW, true).overage).toBe(true);
  });

  it('a rejection on a per-model window adds that window, used up, for the run model', () => {
    const usage = planUsageOf(
      {
        status: 'rejected',
        rateLimitType: 'seven_day_opus',
        resetsAt: SEVEN_DAY_RESETS_AT,
        unifiedWindows: unifiedWindows(0.4, 0.5),
      },
      'claude-opus-5-5',
      NOW,
      false,
    );
    expect(usage.windows.at(-1)).toEqual({
      name: 'seven_day_opus',
      usedPercent: 100,
      resetsAt: at(SEVEN_DAY_RESETS_AT),
      model: 'claude-opus-5-5',
    });
  });
});

function snapshot(windows: UsageSnapshot['windows']): UsageSnapshot {
  return { windows, source: 'test', observedAt: NOW };
}

describe('percent left', () => {
  const later = new Date(NOW.getTime() + 3_600_000);
  const earlier = new Date(NOW.getTime() - 60_000);

  it('is 100 minus the fullest window that binds; unknown is null', () => {
    expect(percentLeft(null, MODEL, NOW)).toBeNull();
    expect(
      percentLeft(
        snapshot([
          { name: 'five_hour', usedPercent: 12, resetsAt: later },
          { name: 'seven_day', usedPercent: 71, resetsAt: later },
        ]),
        MODEL,
        NOW,
      ),
    ).toBe(29);
  });

  it('a window whose reset has passed counts as unused; no window at all leaves everything', () => {
    expect(
      percentLeft(
        snapshot([{ name: 'five_hour', usedPercent: 95, resetsAt: earlier }]),
        MODEL,
        NOW,
      ),
    ).toBe(100);
    expect(percentLeft(snapshot([]), MODEL, NOW)).toBe(100);
  });

  it("a model's own window binds that model only", () => {
    const usage = snapshot([
      { name: 'five_hour', usedPercent: 10, resetsAt: later },
      { name: 'seven_day_opus', usedPercent: 95, resetsAt: later, model: 'claude-opus-5-5' },
    ]);
    expect(percentLeft(usage, 'claude-opus-5-5', NOW)).toBe(5);
    expect(percentLeft(usage, MODEL, NOW)).toBe(90);
  });
});

describe('cooldowns (D7)', () => {
  const t = NOW.getTime();

  it('exhausted lasts until the reset, an hour when none is said', () => {
    const reset = new Date(t + 7_200_000);
    expect(cooldownFor({ errorClass: 'exhausted', resetsAt: reset }, NOW)).toEqual({
      until: reset,
      reason: 'exhausted',
      model: null,
    });
    expect(cooldownFor({ errorClass: 'exhausted', model: 'claude-opus-5-5' }, NOW)).toEqual({
      until: new Date(t + EXHAUSTED_UNKNOWN_RESET_MS),
      reason: 'exhausted',
      model: 'claude-opus-5-5',
    });
  });

  it('rate limited 2 min, unavailable 5 min, a refused login until cleared, nothing else', () => {
    expect(cooldownFor({ errorClass: 'rate_limited' }, NOW)?.until).toEqual(
      new Date(t + RATE_LIMITED_MS),
    );
    expect(RATE_LIMITED_MS).toBe(120_000);
    for (const errorClass of ['unreachable', 'server_error', 'timeout'] as const) {
      expect(cooldownFor({ errorClass }, NOW)).toEqual({
        until: new Date(t + UNAVAILABLE_MS),
        reason: 'unavailable',
        model: null,
      });
    }
    expect(UNAVAILABLE_MS).toBe(300_000);
    expect(cooldownFor({ errorClass: 'auth' }, NOW)).toEqual({
      until: new Date(t + NEEDS_LOGIN_MS),
      reason: 'needs_login',
      model: null,
    });
    expect(cooldownFor({ errorClass: 'bad_request' }, NOW)).toBeNull();
    expect(cooldownFor({ errorClass: 'unknown' }, NOW)).toBeNull();
  });

  it('overage cools down until the used-up window resets', () => {
    const fiveHour = new Date(t + 3_600_000);
    const usage: UsageSnapshot = {
      ...snapshot([
        { name: 'five_hour', usedPercent: 100, resetsAt: fiveHour },
        { name: 'seven_day', usedPercent: 80, resetsAt: new Date(t + 86_400_000) },
      ]),
      overage: true,
    };
    expect(overageCooldown(usage, NOW)).toEqual({
      until: fiveHour,
      reason: 'exhausted',
      model: null,
    });
    expect(overageCooldown({ ...usage, overage: false }, NOW)).toBeNull();
  });
});

function row(over: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    harness: 'claude_code',
    ...DEFAULT_SUBSCRIPTION,
    cooldown: null,
    usage: null,
    ...over,
  };
}

describe('choosing a link (D5)', () => {
  const claude: ChainLink = {
    index: 0,
    harness: 'claude_code',
    model: MODEL,
    family: 'anthropic',
    readOnly: 'held',
  };
  const other: ChainLink = {
    index: 1,
    harness: 'dsh',
    model: 'gpt-x',
    family: 'openai',
    readOnly: 'checked',
  };
  const choose = (
    subscription: SubscriptionRecord | null,
    extra: {
      loggedIn?: boolean;
      excludeFamilies?: string[];
      readOnly?: boolean;
      lookOnlyCopy?: boolean;
    } = {},
  ) =>
    chooseLinks({
      links: [claude, other],
      stateOf: (harness) =>
        harness === 'claude_code'
          ? { subscription, loggedIn: extra.loggedIn ?? true }
          : { subscription: row({ harness: 'dsh' }), loggedIn: true },
      now: NOW,
      ...(extra.excludeFamilies !== undefined && { excludeFamilies: extra.excludeFamilies }),
      ...(extra.readOnly !== undefined && { readOnly: extra.readOnly }),
      ...(extra.lookOnlyCopy !== undefined && { lookOnlyCopy: extra.lookOnlyCopy }),
    });

  it('keeps the order of the usable links', () => {
    expect(choose(row()).usable.map((l) => l.index)).toEqual([0, 1]);
  });

  it('skips each reason, naming it', () => {
    const reasons = [
      choose(row({ enabled: false })),
      choose(null),
      choose(row(), { loggedIn: false }),
      choose(
        row({
          cooldown: { until: new Date(NOW.getTime() + 60_000), reason: 'exhausted', model: null },
        }),
      ),
      choose(
        row({
          minPercentLeft: 10,
          usage: snapshot([
            { name: 'five_hour', usedPercent: 93, resetsAt: new Date(NOW.getTime() + 60_000) },
          ]),
        }),
      ),
      choose(row(), { excludeFamilies: ['anthropic'] }),
    ].map((c) => c.skipped[0]?.reason);
    expect(reasons).toEqual([
      'disabled',
      'disabled',
      'needs_login',
      'cooldown',
      'low_usage',
      'same_family_as_producer',
    ]);
    expect(choose(row(), { readOnly: true }).skipped).toEqual([
      {
        harness: 'dsh',
        model: 'gpt-x',
        reason: 'not_read_only',
        detail: 'cannot hold a read-only run in the container',
      },
    ]);
  });

  // codex-look-only-steps.md: rule 5 skips a `checked` link only on a
  // look-only run that carries no copy of the worktree; a `held` one never.
  it('runs a checked link on a look-only run that carries a copy, and a held one always', () => {
    expect(
      choose(row(), { readOnly: true, lookOnlyCopy: true }).usable.map((l) => l.index),
    ).toEqual([0, 1]);
    expect(choose(row(), { readOnly: false }).skipped).toEqual([]);
    expect(choose(row(), { readOnly: true }).usable.map((l) => l.harness)).toEqual(['claude_code']);
  });

  it('a cooldown that has ended, or holds another model, does not skip', () => {
    expect(
      choose(
        row({
          cooldown: { until: new Date(NOW.getTime() - 1), reason: 'rate_limited', model: null },
        }),
      ).skipped,
    ).toEqual([]);
    expect(
      choose(
        row({
          cooldown: {
            until: new Date(NOW.getTime() + 60_000),
            reason: 'exhausted',
            model: 'claude-opus-5-5',
          },
        }),
      ).skipped,
    ).toEqual([]);
  });

  it('a low last link is skipped too (Q3), and says what is left and when it resets', () => {
    const reset = new Date(NOW.getTime() + 60_000);
    const choice = chooseLinks({
      links: [claude],
      stateOf: () => ({
        subscription: row({
          usage: snapshot([{ name: 'five_hour', usedPercent: 90, resetsAt: reset }]),
        }),
        loggedIn: true,
      }),
      now: NOW,
    });
    expect(choice.usable).toEqual([]);
    expect(choice.skipped[0]?.detail).toBe(`low usage: 10% left, resets ${reset.toISOString()}`);
  });
});
