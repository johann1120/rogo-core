// run-logging 2.9 — the plan-adherence judge (the consistency oracle's sampled half). Old: a reply
// it could not read, or a call that threw, returned null — the same as the judge being off, so
// `llmChecked: false` hid a failed judge. New: `failed` with why, a `consistency_oracle.reply_unparsed`
// warning carrying the reply as evidence, and a `consistency_oracle.judged` line on a verdict.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { info, warn } = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ ...actual.getLogger(), info, warn }) };
});

import { judgePlanAdherence } from '../../../src/change-requests/infrastructure/agents/system/plan-adherence-judge.js';
import {
  registerTextCompletion,
  resetTextCompletion,
} from '../../../src/models/core/ports/TextCompletion.port.js';
import { CONSISTENCY_ORACLE_LLM } from '../../../src/platform/core/domain/settings/planning.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { FakeTextCompletion } from '../../../src/shared/core/ports/__fakes__/FakeTextCompletion.js';

beforeEach(async () => {
  info.mockReset();
  warn.mockReset();
  const settings = new FakeSettings();
  await settings.override(CONSISTENCY_ORACLE_LLM, true);
  registerSettings(settings);
});

afterEach(() => {
  resetTextCompletion();
  resetSettings();
});

describe('the plan-adherence judge says when it failed', () => {
  it('a prose reply is `failed` with kind and detail, and the reply on the warning', async () => {
    const prose = 'The diff looks broadly fine to me, though a test is missing.';
    registerTextCompletion(new FakeTextCompletion(() => prose));
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toStrictEqual({
      status: 'failed',
      detail: "the judge's reply could not be read (no_json): the reply holds no JSON object",
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'no_json',
        detail: 'the reply holds no JSON object',
        evidence: prose,
      }),
      'consistency_oracle.reply_unparsed',
    );
  });

  it('a call that throws is `failed`, its error under `err`', async () => {
    const boom = new Error('subscription cooling down');
    registerTextCompletion(
      new FakeTextCompletion(() => {
        throw boom;
      }),
    );
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toMatchObject({
      status: 'failed',
      detail: expect.stringContaining('subscription cooling down') as unknown,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: boom }),
      'consistency_oracle.llm.failed',
    );
  });

  it('a verdict is `judged`, with an info line — never a warning', async () => {
    registerTextCompletion(
      new FakeTextCompletion(() => '{"satisfiesPlan": false, "reason": "no test"}'),
    );
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toStrictEqual({
      status: 'judged',
      satisfiesPlan: false,
      reason: 'no test',
    });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ satisfiesPlan: false }),
      'consistency_oracle.judged',
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
