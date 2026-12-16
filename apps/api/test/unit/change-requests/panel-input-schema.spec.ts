// The web reads a panel record through `@rogo/api-schemas` (`panelInputSchema`,
// `panelDispositionEntrySchema`); the api writes it from its own types (`PanelInputData`,
// `DispositionEntry`) — review-panels 5.1. These pin the two equal at the type level, so a
// field added on one side and not the other fails `tsc` here, not a reader on the CR page.

import {
  type PanelDispositionAttestationEntry,
  type PanelDispositionEntry,
  type PanelDispositionFindingEntry,
  type PanelInput,
  panelDispositionEntrySchema,
  panelInputSchema,
} from '@rogo/api-schemas';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { PanelInputData } from '../../../src/change-requests/core/domain/activity-panel.js';
import type {
  DispositionAttestationEntry,
  DispositionEntry,
  DispositionFindingEntry,
} from '../../../src/change-requests/core/structured-contract/panel/disposition.js';

describe('panel input schema (api-schemas) and PanelInputData (api)', () => {
  it('are the same type', () => {
    expectTypeOf<PanelInput>().toEqualTypeOf<PanelInputData>();
  });

  it('parses what the api writes for a member and a consolidator', () => {
    const member: PanelInputData = { role: 'member', key: 'm1' };
    const consolidator: PanelInputData = {
      role: 'consolidator',
      keys: ['m1', 'm2'],
      memberRecordIds: ['r1', 'r2'],
      assignmentId: 'a1',
      level: 2,
    };
    expect(panelInputSchema.parse(member)).toEqual(member);
    expect(panelInputSchema.parse(consolidator)).toEqual(consolidator);
  });
});

describe('panel disposition entry (api-schemas) and DispositionEntry (api)', () => {
  it('are the same type', () => {
    expectTypeOf<PanelDispositionEntry>().toEqualTypeOf<DispositionEntry>();
    expectTypeOf<PanelDispositionFindingEntry>().toEqualTypeOf<DispositionFindingEntry>();
    expectTypeOf<PanelDispositionAttestationEntry>().toEqualTypeOf<DispositionAttestationEntry>();
  });

  it('parses an item-level and a member-level entry', () => {
    const kept: DispositionEntry = { member: 'm1', itemId: 'i1', outcome: 'kept', into: 'i1' };
    const overturned: DispositionEntry = { member: 'm2', outcome: 'dropped', reason: 'covered' };
    expect(panelDispositionEntrySchema.parse(kept)).toEqual(kept);
    expect(panelDispositionEntrySchema.parse(overturned)).toEqual(overturned);
  });

  it('parses an attestation entry (in-session-doer-validation 7.1)', () => {
    const overruled: DispositionEntry = {
      kind: 'attestation',
      member: 'm2',
      producer: 'solution_architect',
      obligationId: 'check.side-effects#2',
      reason: 'the send is keyed',
    };
    expect(panelDispositionEntrySchema.parse(overruled)).toEqual(overruled);
  });
});
