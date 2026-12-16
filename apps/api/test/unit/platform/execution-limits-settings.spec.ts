import { describe, expect, it } from 'vitest';

import { MAX_DEPLOY_TIMEOUT_MS } from '../../../src/change-requests/core/domain/deploy-file.js';
import {
  DISPATCH_MAX_INTERRUPT_RESUMES,
  DISPATCH_MAX_REDOS_PER_CHANGE_REQUEST,
} from '../../../src/platform/core/domain/settings/dispatcher.js';
import { frozenValue } from '../../../src/platform/core/domain/settings/frozen.js';
import * as harnesses from '../../../src/platform/core/domain/settings/harnesses.js';
import {
  defaultHeadlessRunCaps,
  headlessRunCapsOf,
} from '../../../src/platform/core/domain/settings/headless-limits.js';
import { SETTINGS, settingByKey } from '../../../src/platform/core/domain/settings/index.js';
import {
  INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS,
  INTAKE_HEADLESS_MAXIMUM_ATTEMPTS,
  INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS,
} from '../../../src/platform/core/domain/settings/intake.js';
import {
  resolveSetting,
  snapshotValues,
} from '../../../src/platform/core/domain/settings/resolve.js';
import * as review from '../../../src/platform/core/domain/settings/review-and-ship.js';
import {
  RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS,
  RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS,
  RUN_ANALYSIS_MAXIMUM_ATTEMPTS,
  RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT,
  RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS,
  RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS,
  RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS,
} from '../../../src/platform/core/domain/settings/run-analysis.js';
import * as sessions from '../../../src/platform/core/domain/settings/sessions.js';
import {
  GLOBAL_SCOPE,
  type Setting,
  type SettingOverride,
  type SettingScope,
} from '../../../src/platform/core/domain/settings/setting.js';
import { parseSettingValue } from '../../../src/platform/core/domain/settings/value.js';
import * as workflow from '../../../src/platform/core/domain/settings/workflow.js';

type NumericSetting = Setting<'integer'> | Setting<'number'>;
const LIMITS: readonly [NumericSetting, number, number, number][] = [
  [harnesses.HEADLESS_MAX_FOLLOW_UPS, 5, 0, 10],
  [harnesses.HEADLESS_SOFT_DEADLINE_MARGIN_MS, 300_000, 0, 1_200_000],
  [harnesses.HEADLESS_MAX_REJECTED_SUBMITS, 14, 1, 50],
  [harnesses.ACP_MAX_UPSTREAM_RETRIES, 2, 0, 10],
  [workflow.AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS, 7_200_000, 1_800_000, 86_400_000],
  [workflow.AGENT_STEP_HEARTBEAT_TIMEOUT_MS, 90_000, 30_000, 600_000],
  [harnesses.HEADLESS_SOFT_TURN_CAP_SHARE, 0.9, 0.1, 1],
  [harnesses.HEADLESS_COMPLETION_IO_TIMEOUT_MS, 300_000, 1000, 3_600_000],
  [harnesses.HEADLESS_DOCUMENT_SCRIPTS_TIMEOUT_MS, 900_000, 1000, 7_200_000],
  [harnesses.HEADLESS_REPO_CHECKS_TIMEOUT_MS, 7_200_000, 1000, 7_200_000],
  [harnesses.HEADLESS_MAX_CONTINUATIONS, 2, 0, 20],
  [workflow.WORKFLOW_AUTO_RETRY_CAP, 2, 0, 20],
  [workflow.AGENT_STEP_MAXIMUM_ATTEMPTS, 1, 1, 20],
  [workflow.PANEL_MEMBER_MAXIMUM_ATTEMPTS, 1, 1, 20],
  [workflow.SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS, 0, 0, 100],
  [workflow.SYSTEM_RETRY_INITIAL_INTERVAL_MS, 2000, 1, 600_000],
  [workflow.SYSTEM_RETRY_MAXIMUM_INTERVAL_MS, 60_000, 1, 3_600_000],
  [workflow.SYSTEM_RETRY_BACKOFF_COEFFICIENT, 2, 1, 10],
  [workflow.ASK_PERSON_JUDGE_TRIES, 3, 1, 20],
  [workflow.ASK_PERSON_JUDGE_MAX_FALLBACKS, 2, 0, 2],
  [workflow.ASK_PERSON_JUDGE_SLOT_WAIT_MS, 3000, 0, 60_000],
  [review.REVIEW_MAX_CYCLES, 5, 1, 20],
  [review.FINAL_REVIEW_MAX_CYCLES, 4, 1, 20],
  [review.REVIEW_L1_MAX_CYCLES, 2, 1, 20],
  [review.VERIFICATION_MAX_FAILURES, 5, 1, 20],
  [review.GIT_PUSH_MAX_RETRIES, 3, 0, 20],
  [review.GIT_PUSH_RETRY_INITIAL_DELAY_MS, 2000, 0, 600_000],
  [review.GIT_PUSH_RETRY_BACKOFF_COEFFICIENT, 2.5, 1, 10],
  [review.GIT_PUSH_RETRY_MAX_DELAY_MS, 10_000, 0, 600_000],
  [review.GITHUB_MERGE_ATTEMPTS, 4, 1, 20],
  [review.GITHUB_MERGE_BACKOFF_MS, 1500, 0, 600_000],
  [INTAKE_HEADLESS_MAXIMUM_ATTEMPTS, 1, 1, 20],
  [RUN_ANALYSIS_MAXIMUM_ATTEMPTS, 12, 1, 100],
  [RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS, 30_000, 1, 600_000],
  [RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT, 2, 1, 10],
  [RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS, 600_000, 1, 3_600_000],
  [RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS, 5, 1, 100],
  [DISPATCH_MAX_INTERRUPT_RESUMES, 2, 0, 20],
  [DISPATCH_MAX_REDOS_PER_CHANGE_REQUEST, 2, 0, 20],
];
const REPOSITORY: SettingScope = { level: 'repository', id: 'repo-1' };

function override(setting: NumericSetting, value: number): SettingOverride {
  return {
    key: setting.key,
    scope: REPOSITORY,
    value,
    changedBy: 'person-1',
    changedAt: new Date(0),
  };
}

function resolve(setting: NumericSetting, value: number): number {
  return resolveSetting(setting, {
    overrides: [override(setting, value)],
    chain: [REPOSITORY, GLOBAL_SCOPE],
    env: {},
  }).value;
}

describe('execution settings survive later operator changes', () => {
  it.each(LIMITS)('%s', (setting, expectedDefault, min, max) => {
    expect(settingByKey(setting.key)).toBe(setting);
    expect(setting.default).toBe(expectedDefault);
    expect(setting.scopes).toEqual(['global', 'customer', 'repository']);
    expect(setting.effect).toBe('change_request');
    expect(parseSettingValue(setting, min).ok).toBe(true);
    expect(parseSettingValue(setting, max).ok).toBe(true);
    expect(parseSettingValue(setting, min - 1).ok).toBe(false);
    expect(parseSettingValue(setting, max + 1).ok).toBe(false);
    const frozen = snapshotValues(SETTINGS, (entry) =>
      entry.key === setting.key ? resolve(setting, min) : entry.default,
    );
    expect(frozenValue(frozen, setting)).toBe(min);
    expect(resolve(setting, max)).toBe(max);
    expect(frozenValue(frozen, setting)).toBe(min);
    expect(frozenValue(null, setting)).toBe(expectedDefault);
  });

  it('keeps the monitor retry setting global and captures it when its worker starts', () => {
    const setting = workflow.INVARIANT_MONITOR_MAXIMUM_ATTEMPTS;
    expect(settingByKey(setting.key)).toBe(setting);
    expect(setting.default).toBe(2);
    expect(setting.scopes).toEqual(['global']);
    expect(setting.effect).toBe('restart');
    expect(parseSettingValue(setting, 0).ok).toBe(false);
    expect(parseSettingValue(setting, 21).ok).toBe(false);
  });

  it('resolves every headless field from the supplied frozen reader', () => {
    const readKeys: string[] = [];
    const values = headlessRunCapsOf((setting) => {
      readKeys.push(setting.key);
      return frozenValue({ [setting.key]: setting.min }, setting);
    });
    expect(values).toEqual({
      softDeadlineMarginMs: 0,
      maxRejectedSubmits: 1,
      maxFollowUps: 0,
      maxUpstreamRetries: 0,
      softTurnCapShare: 0.1,
      maxContinuations: 0,
      completionIoTimeoutMs: 1000,
      documentScriptsTimeoutMs: 1000,
      repoChecksTimeoutMs: 1000,
      claimVerifierTurnsPerClaim: 1,
      claimVerifierMsPerClaim: 1000,
      claimVerifierAttempts: 1,
      maxTurns: 1,
      maxToolCalls: 1,
      verificationLintTimeoutMs: 1000,
      verificationCommandTimeoutMs: 1000,
      requiredVerificationTimeoutMs: 1000,
      verificationReserveMs: 0,
    });
    expect(new Set(readKeys).size).toBe(18);
    expect(defaultHeadlessRunCaps()).toEqual({
      softDeadlineMarginMs: 300_000,
      maxRejectedSubmits: 14,
      maxFollowUps: 5,
      maxUpstreamRetries: 2,
      softTurnCapShare: 0.9,
      maxContinuations: 2,
      completionIoTimeoutMs: 300_000,
      documentScriptsTimeoutMs: 900_000,
      repoChecksTimeoutMs: 7_200_000,
      claimVerifierTurnsPerClaim: 25,
      claimVerifierMsPerClaim: 180_000,
      claimVerifierAttempts: 2,
      maxTurns: 1000,
      maxToolCalls: 1000,
      verificationLintTimeoutMs: 3_000_000,
      verificationCommandTimeoutMs: 300_000,
      requiredVerificationTimeoutMs: 1_200_000,
      verificationReserveMs: 600_000,
    });
  });
});

// The step timeouts read live, global only (_plans/settings-registry/step-execution-limits.md 1.5).
describe('live step timeouts', () => {
  const LIVE: readonly [NumericSetting, number, number, number][] = [
    [INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS, 2_700_000, 300_000, 86_400_000],
    [INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS, 90_000, 30_000, 600_000],
    [RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS, 3_600_000, 300_000, 86_400_000],
    [RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS, 90_000, 30_000, 600_000],
  ];

  it.each(LIVE)('%s', (setting, expectedDefault, min, max) => {
    expect(settingByKey(setting.key)).toBe(setting);
    expect(setting.default).toBe(expectedDefault);
    expect(setting.scopes).toEqual(['global']);
    expect(setting.effect).toBe('live');
    expect(parseSettingValue(setting, min).ok).toBe(true);
    expect(parseSettingValue(setting, max).ok).toBe(true);
    expect(parseSettingValue(setting, min - 1).ok).toBe(false);
    expect(parseSettingValue(setting, max + 1).ok).toBe(false);
  });
});

describe('step execution limits, as declared', () => {
  it("keeps the step timeout's minimum above the longest deploy run", () => {
    expect(workflow.AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS.min).toBeGreaterThan(
      MAX_DEPLOY_TIMEOUT_MS,
    );
  });

  it("keeps the soft-deadline margin's maximum below the step timeout's minimum", () => {
    expect(harnesses.HEADLESS_SOFT_DEADLINE_MARGIN_MS.max).toBeLessThan(
      workflow.AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS.min ?? 0,
    );
  });

  it('says which harnesses read the caps', () => {
    expect(harnesses.ACP_MAX_UPSTREAM_RETRIES.description).toContain(
      'ACP harnesses (dsh, codex, grok), not headless Claude',
    );
    // design-review-convergence 8.8: headless Claude honours `onTurnEnd`, so the soft deadline
    // and the follow-up bound reach it too; and it stops at the rejected-submit ceiling as the ACP
    // runner does (one-citation-reader-and-shared-helpers 1.5).
    for (const cap of [
      harnesses.HEADLESS_SOFT_DEADLINE_MARGIN_MS,
      harnesses.HEADLESS_MAX_FOLLOW_UPS,
      harnesses.HEADLESS_MAX_REJECTED_SUBMITS,
    ]) {
      expect(cap.description).toContain(
        'every headless harness: the ACP harnesses (dsh, codex, grok) and headless Claude',
      );
    }
  });
});

// _plans/agent-run-caps-as-settings.md 1.1: the turn caps, by the unit they count. The headless
// pair freezes per change request; the session pair is read when a session opens.
describe('turn caps as settings', () => {
  const TURN_CAPS: readonly [NumericSetting, string, Setting['effect']][] = [
    [harnesses.HEADLESS_MAX_TURNS, 'harnesses.headless.maxTurns', 'change_request'],
    [harnesses.HEADLESS_MAX_TOOL_CALLS, 'harnesses.headless.maxToolCalls', 'change_request'],
    [sessions.SESSION_MAX_TURNS, 'sessions.maxTurns', 'live'],
    [sessions.SESSION_MAX_TOOL_CALLS, 'sessions.maxToolCalls', 'live'],
  ];

  it.each(TURN_CAPS)('%s', (setting, key, effect) => {
    expect(settingByKey(key)).toBe(setting);
    expect(setting.kind).toBe('integer');
    expect(setting.default).toBe(1000);
    expect(setting.scopes).toEqual(['global', 'customer', 'repository']);
    expect(setting.effect).toBe(effect);
    expect(parseSettingValue(setting, 1).ok).toBe(true);
    expect(parseSettingValue(setting, 10_000).ok).toBe(true);
    expect(parseSettingValue(setting, 0).ok).toBe(false);
    expect(parseSettingValue(setting, 10_001).ok).toBe(false);
    expect(resolve(setting, 7)).toBe(7);
    expect(setting.description).toMatch(/intake draft or the golden eval/);
  });

  it('names the unit and the harnesses that read it', () => {
    for (const setting of [harnesses.HEADLESS_MAX_TURNS, sessions.SESSION_MAX_TURNS]) {
      expect(setting.description).toMatch(/model turns/);
      expect(setting.description).toMatch(/Claude Code/);
    }
    for (const setting of [harnesses.HEADLESS_MAX_TOOL_CALLS, sessions.SESSION_MAX_TOOL_CALLS]) {
      expect(setting.description).toMatch(/tool calls/);
      expect(setting.description).toMatch(/dsh, codex, grok/);
    }
  });

  it('freezes the headless pair into a change request; a snapshot without them reads 1000', () => {
    const frozen = snapshotValues(SETTINGS, (entry) =>
      entry === harnesses.HEADLESS_MAX_TURNS ? 7 : entry.default,
    );
    expect(frozenValue(frozen, harnesses.HEADLESS_MAX_TURNS)).toBe(7);
    expect(frozenValue(frozen, harnesses.HEADLESS_MAX_TOOL_CALLS)).toBe(1000);
    expect(frozen).not.toHaveProperty('sessions.maxTurns');
    expect(frozenValue({ 'planning.step.maxDoesEntries': 12 }, harnesses.HEADLESS_MAX_TURNS)).toBe(
      1000,
    );
  });
});
