'use client';

// The forms a park's offers need (_plans/next-actions.md 2.1, 4.5), registered by kind for
// `<OfferedActions>` on the CR page: the override's reason (with a closer's step statuses), the
// rounds a grant adds (with the gate's budget), and the redo —
// which opens the page's redo dialog (`RedoHost`), where the target, the preview and what it
// replaces are read before anything happens.

import type { CrState } from '@rogo/api-schemas';
import { useEffect } from 'react';

import type { OfferFormProps, OfferForms } from '@/shared/components/ui/offered-actions';

import type { ParkedGateView } from '../../lib/snapshotTypes';
import { FindingDecisionForm } from './FindingDecisionForm';
import { GrantRoundsOfferForm } from './GrantGateBudgetForm';
import { OverrideOfferForm } from './OverrideReviewForm';
import { WaiveCheckForm } from './WaiveCheckForm';

// The redo dialog is the page's: opening it is the form, and the dialog sends the redo.
function OpensRedoDialog({
  onCancel,
  openRedo,
}: Pick<OfferFormProps, 'onCancel'> & { readonly openRedo: () => void }) {
  useEffect(() => {
    openRedo();
    onCancel();
  }, [openRedo, onCancel]);
  return null;
}

// What the forms read off the page: the gate's name and its parked view (the closer's statuses),
// and the state the round grant's budget is read from.
export interface ParkFormContext {
  readonly gateLabel: string | null;
  readonly parkedGate: ParkedGateView | null;
  readonly state: CrState | null;
}

export function parkOfferForms(
  openRedo: (() => void) | undefined,
  context: ParkFormContext,
): OfferForms {
  const { state } = context;
  return {
    decide_finding: (props) => (
      <FindingDecisionForm
        key={props.offer.subject.version}
        {...props}
        finding={state?.park?.finding}
      />
    ),
    waive_check: (props) => <WaiveCheckForm {...props} />,
    override_reason: (props) => (
      <OverrideOfferForm
        {...props}
        gateLabel={context.gateLabel ?? 'the review'}
        parkedGate={context.parkedGate}
      />
    ),
    ...(state === null
      ? {}
      : { grant_rounds: (props) => <GrantRoundsOfferForm {...props} state={state} /> }),
    ...(openRedo === undefined
      ? {}
      : { redo: (props) => <OpensRedoDialog onCancel={props.onCancel} openRedo={openRedo} /> }),
  };
}
