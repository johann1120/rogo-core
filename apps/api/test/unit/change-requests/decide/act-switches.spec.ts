// The act gating (_plans/jev/jev-pilots-implementation.md 7.1, 7.4): every switch off by default —
// no purpose listed in ROGO_DECIDE_ACT, every `actThreshold` `{}` — so no answer acts and nothing
// is read for one; a threshold is one number or one per question, for the model that answered
// only, so a fallback that answered with no threshold of its own stays as declared; and the boot
// warning for a purpose listed to act whose primary model has no threshold.

import { type Logger, pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type ActWarning,
  warnActWithoutThreshold,
} from '../../../../src/change-requests/core/decide/act/boot-warning.js';
import {
  actList,
  configureDecide,
  decide,
  decideMayAct,
  effectiveModeOf,
} from '../../../../src/change-requests/core/decide/decide.js';
import {
  actThresholdFor,
  DECIDE_PURPOSE_NAMES,
  decidePurpose,
  decideUseId,
} from '../../../../src/change-requests/core/decide/purposes.js';
import { registerModelUses } from '../../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { clearActThresholds, setActThresholds } from '../../../_helpers/act-switches.js';
import {
  DECIDE_SPEC_SETTINGS,
  type DecideFakes,
  JEV,
  JEV_KEY,
  never,
  resetDecideFakes,
  wireDecideFakes,
} from '../../../_helpers/decide-fakes.js';

const BACKUP = fakeEntry({
  id: 'e-backup',
  providerId: 'local',
  servedName: 'system-one-local',
  label: 'Local System One',
  family: 'jev',
  contextWindow: 64_000,
});
const BACKUP_KEY = 'local/system-one-local';

// A logger that keeps what it was told.
function recordingLogger(): { logger: Logger; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: 'debug' },
    {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );
  return { logger, lines };
}

const PARK_QUESTIONS = [
  {
    id: 'next_action',
    kind: 'choice' as const,
    instructions: 'What next?',
    options: [
      { key: 'resume', criterion: 'Resume.' },
      { key: 'redo:3', criterion: 'Redo design.' },
    ],
  },
  { id: 'resume_alone_passes', kind: 'noul' as const, instructions: 'Would Resume pass?' },
];

describe('the act switches, off by default', () => {
  let fakes: DecideFakes;

  beforeEach(() => {
    fakes = wireDecideFakes();
  });
  afterEach(() => {
    clearActThresholds();
    resetDecideFakes();
  });

  it('lists no purpose and holds no threshold: nothing may act', () => {
    expect(actList()).toEqual([]);
    for (const name of DECIDE_PURPOSE_NAMES) {
      expect(decidePurpose(name).actThreshold).toEqual({});
      expect(decideMayAct(name)).toBe(false);
      expect(effectiveModeOf(name, JEV_KEY)).toBe(decidePurpose(name).mode);
    }
  });

  it('an answer under the defaults carries its declared mode, never act', async () => {
    const result = await decide('park_triage', {
      state: { reason: 'a 429 from the provider' },
      questions: PARK_QUESTIONS,
      subject: { kind: 'park', key: 'cr-1:1' },
      scope: {},
    });
    expect(result).toMatchObject({ status: 'answered', model: JEV_KEY, mode: 'advise' });
  });

  it('a threshold alone does not act; listed alone does not either; both do', () => {
    setActThresholds('park_triage', { [JEV_KEY]: 0.9 });
    expect(decideMayAct('park_triage')).toBe(false);
    expect(effectiveModeOf('park_triage', JEV_KEY)).toBe('advise');

    clearActThresholds();
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['park_triage'] });
    expect(decideMayAct('park_triage')).toBe(false);
    expect(effectiveModeOf('park_triage', JEV_KEY)).toBe('advise');

    setActThresholds('park_triage', { [JEV_KEY]: 0.9 });
    expect(decideMayAct('park_triage')).toBe(true);
    expect(effectiveModeOf('park_triage', JEV_KEY)).toBe('act');
    // Listed for park_triage only: the ledger stays as declared.
    expect(decideMayAct('gate_comment_addressed')).toBe(false);
  });

  it('a fallback that answered with no threshold of its own stays as declared', async () => {
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['park_triage'] });
    setActThresholds('park_triage', { [JEV_KEY]: 0.9 });
    const uses = new FakeModelUses([JEV, BACKUP]);
    await uses.set(
      decideUseId('park_triage'),
      { entryId: JEV.id, fallbackEntryIds: [BACKUP.id] },
      'test',
    );
    registerModelUses(uses);
    fakes.model.script(JEV_KEY, { ok: false, reason: 'failed', detail: '503' });

    const result = await decide('park_triage', {
      state: { reason: 'a 429 from the provider' },
      questions: PARK_QUESTIONS,
      subject: { kind: 'park', key: 'cr-1:2' },
      scope: {},
    });
    expect(result).toMatchObject({ status: 'answered', model: BACKUP_KEY, mode: 'advise' });
    expect(actThresholdFor(decidePurpose('park_triage'), BACKUP_KEY, 'next_action')).toBeNull();
    // The primary's own answer would act.
    expect(effectiveModeOf('park_triage', JEV_KEY)).toBe('act');
  });
});

describe('actThresholdFor', () => {
  afterEach(() => {
    clearActThresholds();
  });

  it('one number holds for every question; a record per question; none for the rest', () => {
    setActThresholds('park_triage', {
      [JEV_KEY]: 0.9,
      [BACKUP_KEY]: { next_action: 0.85, resume_alone_passes: 0.8 },
    });
    const park = decidePurpose('park_triage');
    expect(actThresholdFor(park, JEV_KEY, 'next_action')).toBe(0.9);
    expect(actThresholdFor(park, JEV_KEY, 'resume_alone_passes')).toBe(0.9);
    expect(actThresholdFor(park, BACKUP_KEY, 'next_action')).toBe(0.85);
    expect(actThresholdFor(park, BACKUP_KEY, 'resume_alone_passes')).toBe(0.8);
    expect(actThresholdFor(park, BACKUP_KEY, 'cause')).toBeNull();
    expect(actThresholdFor(park, 'openrouter/typesafe/jev-1.13.0', 'next_action')).toBeNull();
    expect(actThresholdFor(park, null, 'next_action')).toBeNull();
    expect(actThresholdFor(park, 'constructor', 'next_action')).toBeNull();
  });

  it('a value that is no probability never acts', () => {
    setActThresholds('park_triage', {
      'a/zero': 0,
      'b/over': 1.5,
      'c/nan': Number.NaN,
      'd/inner': { next_action: -1 },
    });
    const park = decidePurpose('park_triage');
    for (const model of ['a/zero', 'b/over', 'c/nan', 'd/inner']) {
      expect(actThresholdFor(park, model, 'next_action')).toBeNull();
    }
  });
});

describe('the boot warning', () => {
  let fakes: DecideFakes;
  let reads: number;

  beforeEach(() => {
    fakes = wireDecideFakes();
    reads = 0;
    fakes.uses.beforeGet = () => {
      reads += 1;
      return Promise.resolve();
    };
  });
  afterEach(() => {
    clearActThresholds();
    resetDecideFakes();
  });

  it('with nothing listed reads nothing and says nothing', async () => {
    const { logger, lines } = recordingLogger();
    expect(await warnActWithoutThreshold(logger)).toEqual([]);
    expect(reads).toBe(0);
    expect(lines).toEqual([]);
  });

  it('warns for a listed purpose whose primary has no threshold, naming the model', async () => {
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['park_triage', 'gate_comment_addressed'] });
    setActThresholds('gate_comment_addressed', { [JEV_KEY]: { addressed: 0.9 } });
    // park_triage holds a threshold for another model only: its primary's answers never act.
    setActThresholds('park_triage', { [BACKUP_KEY]: 0.9 });
    const { logger, lines } = recordingLogger();

    const warnings = await warnActWithoutThreshold(logger);

    const expected: ActWarning[] = [
      { kind: 'no_threshold', name: 'park_triage', model: JEV_KEY, thresholdModels: [BACKUP_KEY] },
    ];
    expect(warnings).toEqual(expected);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      msg: 'decide.act.no_threshold',
      purpose: 'park_triage',
      model: JEV_KEY,
    });
  });

  it('a threshold of {} counts as none', async () => {
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['tool_call_guard'] });
    const { logger } = recordingLogger();
    expect(await warnActWithoutThreshold(logger)).toEqual([
      { kind: 'no_threshold', name: 'tool_call_guard', model: JEV_KEY, thresholdModels: [] },
    ]);
  });

  it('says so for a name that is no purpose, and for a use that names no model', async () => {
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['similar_work', 'provider_error_text'] });
    await fakes.uses.set(
      decideUseId('provider_error_text'),
      { entryId: null, fallbackEntryIds: [] },
      'test',
    );
    const { logger, lines } = recordingLogger();
    expect(await warnActWithoutThreshold(logger)).toEqual([
      { kind: 'unknown_purpose', name: 'similar_work' },
      { kind: 'no_model', name: 'provider_error_text' },
    ]);
    expect(lines.map((l) => l['msg'])).toEqual([
      'decide.act.unknown_purpose',
      'decide.act.no_model',
    ]);
  });

  it('a model use that hangs is said within DECIDE_TIMEOUT_MS, never thrown', async () => {
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['park_triage'], timeoutMs: 40 });
    fakes.uses.beforeGet = () => never();
    const { logger } = recordingLogger();
    const started = Date.now();
    const warnings = await warnActWithoutThreshold(logger);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(warnings).toEqual([
      { kind: 'unread', name: 'park_triage', detail: 'decide act: timed out' },
    ]);
  });

  it('a listed purpose whose primary has its threshold is fine', async () => {
    configureDecide({ ...DECIDE_SPEC_SETTINGS, act: ['park_triage'] });
    setActThresholds('park_triage', { [JEV_KEY]: { next_action: 0.9, resume_alone_passes: 0.9 } });
    const { logger, lines } = recordingLogger();
    expect(await warnActWithoutThreshold(logger)).toEqual([]);
    expect(lines).toEqual([]);
  });
});
