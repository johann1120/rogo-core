// Reworking an Epic's plan, in words (stage 4, 9b): the reason the Dispatcher's judgement fills
// in, the dialog's hint, the proposal read against the Epic — each draft kept, restated or
// dropped by name, the new ones, the started ones told or untouched, the decisions and contracts
// that change, v1 and v2 side by side — and approve's words before and after.

import type { DispatchReport } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  CR,
  EPIC_AFTER,
  EPIC_BEFORE,
  INTAKE_1,
  INTAKE_1_ENTRIES,
  INTAKE_2,
  INTAKE_2_RECORDS,
  REWORK_PROPOSAL,
} from './__fixtures__/rework';
import {
  countsWords,
  reasonFromJudgement,
  reworkApproveWords,
  reworkDialogHint,
  reworkModel,
  reworkOutcomeWords,
} from './rework-words';

// CR-7's brief as intake 1 wrote it.
const BEFORE = new Map(INTAKE_1_ENTRIES.filter((e) => e.key === 'C3').map((e) => [CR[7], e]));

function modelBefore() {
  return reworkModel({
    proposal: REWORK_PROPOSAL,
    epic: EPIC_BEFORE,
    intakeId: INTAKE_2,
    recorded: [],
    before: BEFORE,
  });
}

function modelAfter() {
  return reworkModel({
    proposal: REWORK_PROPOSAL,
    epic: EPIC_AFTER,
    intakeId: INTAKE_2,
    recorded: INTAKE_2_RECORDS,
    before: BEFORE,
  });
}

const CR_REF = {
  kind: 'change_request' as const,
  id: CR[7],
  displayNumber: 'CR-7',
  title: 'Refund dialog on the payment page',
  repositoryId: '00000000-0000-4000-8000-0000000000b1',
  repositoryName: 'ledgerly-api',
  workItemId: null,
  station: 'queued' as const,
  state: 'queued' as const,
  started: false,
};

function report(over: Partial<DispatchReport> = {}): DispatchReport {
  return {
    customerId: '00000000-0000-4000-8000-000000000002',
    acts: false,
    evaluatedAt: '2026-09-29T10:31:00.000Z',
    next: [],
    outOfDate: [],
    overlaps: [],
    dismissed: 0,
    acted: [],
    judged: { today: 1, max: 50 },
    ...over,
  };
}

const JUDGEMENT = {
  id: '00000000-0000-4000-8000-00000000d001',
  status: 'affects' as const,
  reason: 'CR-9 stores captured amounts in minor units; this brief sends decimals.',
  redo: 'brief' as const,
  note: 'Send amount_minor.',
  at: '2026-09-29T10:31:00.000Z',
};

describe('the reason from a judgement', () => {
  it('finds a landed finding’s judgement and says its reason, then its note', () => {
    const found = reasonFromJudgement(
      report({
        outOfDate: [
          {
            kind: 'landed',
            key: 'landed:x',
            changeRequest: CR_REF,
            basis: { kind: 'brief', sha: 'abc', at: null },
            landed: [],
            judgement: JUDGEMENT,
            proposes: null,
          },
        ],
      }),
      JUDGEMENT.id,
    );
    expect(found).toEqual({
      reason: `${JUDGEMENT.reason}\n\nSend amount_minor.`,
      changeRequest: 'CR-7',
    });
  });

  it('finds one on a draft whose turn has come, and nothing for a judgement no longer there', () => {
    const r = report({
      next: [
        {
          kind: 'ready_out_of_date',
          changeRequest: CR_REF,
          since: 'x',
          held: null,
          judgement: { ...JUDGEMENT, note: null },
          proposes: null,
          advice: null,
        },
      ],
    });
    expect(reasonFromJudgement(r, JUDGEMENT.id)?.reason).toBe(JUDGEMENT.reason);
    expect(reasonFromJudgement(r, '00000000-0000-4000-8000-00000000d999')).toBeNull();
  });
});

describe('the dialog', () => {
  it('says what the rework reads and writes, by the plan’s version and the Epic’s count', () => {
    expect(reworkDialogHint('E-3', EPIC_BEFORE)).toBe(
      'An intake reads plan v1, the five change requests of E-3 and what landed since, and proposes plan v2. It keeps, restates or drops each draft; a started change request is only told what changes for it.',
    );
    expect(reworkDialogHint('E-3', null)).toContain('reads the plan, the change requests of E-3');
  });
});

describe('the rework proposal against the Epic', () => {
  it('names each draft kept, restated or dropped, with the brief a restated one had', () => {
    const { drafts } = modelBefore();
    expect(drafts.map((d) => [d.ref.label, d.action])).toEqual([
      ['CR-7', 'restate'],
      ['CR-8', 'keep'],
      ['CR-10', 'drop'],
    ]);
    const [restated] = drafts;
    expect(restated?.entry?.requirements?.[0]?.title).toBe('The dialog sends amount_minor');
    expect(restated?.before?.requirements?.[0]?.title).toBe(
      'The dialog sends the amount the merchant types',
    );
    expect(drafts[2]?.why).toBe('It comes after CR-6, which failed.');
  });

  it('marks a draft the proposal does not name yet as undecided', () => {
    const { drafts } = reworkModel({
      proposal: { ...REWORK_PROPOSAL, rework: { drop: [], affected: [] } },
      epic: EPIC_BEFORE,
      intakeId: INTAKE_2,
      recorded: [],
      before: new Map(),
    });
    expect(drafts.find((d) => d.ref.label === 'CR-10')?.action).toBeNull();
  });

  it('lists the new ones by key with what they come after, and the started ones told or untouched', () => {
    const model = modelBefore();
    expect(model.created.map((c) => [c.label, c.after])).toEqual([
      ['C4', ['CR-5']],
      ['C5', ['C4']],
    ]);
    // CR-6 failed: closed, so neither told nor listed.
    expect(model.started.map((s) => [s.ref.label, s.affected])).toEqual([
      ['CR-5', 'Refund amounts are in minor units.'],
    ]);
    expect(countsWords(model.counts)).toBe('2 new, 1 restated, 1 kept, 1 dropped, 1 started told');
  });

  it('says of each decision and contract whether it was added, changed, kept or removed', () => {
    const rows = modelBefore().plan.map((row) => [row.key, row.change, row.was]);
    expect(rows).toEqual([
      ['ED1', 'changed', 'Refund amounts: Decimals with two places'],
      ['ED2', 'kept', null],
      ['ED3', 'added', null],
      ['ED4', 'removed', null],
      ['T1', 'changed', 'POST /refunds takes amount'],
    ]);
  });

  it('sets v1’s waves beside v2’s: gone, restated, new, told and dropped', () => {
    const { base, next } = modelBefore();
    expect(base?.version).toBe(1);
    expect(base?.source).toEqual({ feature: 'cr-intake', id: INTAKE_1 });
    expect(base?.waves.map((w) => w.map((r) => [r.label, r.note, r.gone]))).toEqual([
      [
        ['CR-5', null, false],
        ['CR-6', 'failed', true],
      ],
      [
        ['CR-7', 'after CR-5', false],
        ['CR-8', 'after CR-5', false],
        ['CR-10', 'after CR-6, CR-8', false],
      ],
    ]);
    expect(next.version).toBe(2);
    expect(next.recorded).toBe(false);
    expect(next.waves.map((w) => w.map((r) => [r.label, r.badge, r.note]))).toEqual([
      [['CR-5', 'affected', 'told']],
      [
        ['CR-7', 'restated', 'after CR-5'],
        ['CR-8', null, 'after CR-5'],
        ['C4', 'new', 'after CR-5'],
      ],
      [['C5', 'new', 'after C4']],
    ]);
    expect(next.dropped.map((r) => [r.label, r.badge, r.gone])).toEqual([
      ['CR-10', 'dropped', true],
    ]);
  });

  it('once approved, names the created ones by number and knows v2 as recorded', () => {
    const model = modelAfter();
    expect(model.created.map((c) => c.label)).toEqual(['CR-17', 'CR-18']);
    expect(model.base).toBeNull();
    expect(model.next).toMatchObject({ version: 2, recorded: true });
    // Dropped and cancelled now, still named as dropped; what it created is not the Epic's draft
    // or started one.
    expect(model.drafts.map((d) => [d.ref.label, d.action])).toEqual([
      ['CR-7', 'restate'],
      ['CR-8', 'keep'],
      ['CR-10', 'drop'],
    ]);
    expect(model.started.map((s) => s.ref.label)).toEqual(['CR-5']);
  });
});

describe('approve, in words', () => {
  it('says what approving records, restates, cancels, creates and tells', () => {
    expect(reworkApproveWords(modelBefore())).toEqual({
      label: 'Approve plan v2',
      accepts:
        'Approving records plan v2, restates CR-7, cancels CR-10 with the reason, creates 2 new change requests with what they come after, and tells CR-5 what changes. It starts nothing: the Dispatcher starts each change request when its turn comes, or you do.',
    });
  });

  // Plan step 1.8: approving starts none, so who starts them is said; an approval from before it
  // that started one reads as it did.
  it('says what it did, and who starts them', () => {
    expect(reworkOutcomeWords(modelAfter(), new Set())).toBe(
      'Plan v2 recorded: CR-7 restated, CR-10 cancelled with the reason, CR-17 and CR-18 created. The Dispatcher shows CR-5 out of date against v2. Nothing started: the Dispatcher starts each when its turn comes, or you can start one yourself.',
    );
    expect(reworkOutcomeWords(modelAfter(), new Set([CR[17]]))).toContain(
      'CR-17 started; the others wait their turn.',
    );
  });
});
