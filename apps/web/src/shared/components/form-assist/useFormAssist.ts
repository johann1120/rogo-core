'use client';

// The form binding of a target chat (_plans/target-chat-and-attachments.md, 6.1): the latest
// pending value the assistant proposed for each field, and Accept / Dismiss for it. Accept applies
// the value through the form's own `apply` — the pane's draft, so its dirty state, its save and
// its refusals stay the pane's — then records the decision; Dismiss only records it. Pure over
// the chat's proposals, so a proposal read back from the server and one just made look the same.

import type { FormValues, TargetProposalOutcome, TargetProposalWire } from '@rogo/api-schemas';
import { createContext, useCallback, useContext, useMemo } from 'react';

// What the binding needs of a target chat (`useTargetChat` gives it).
export interface FormAssistChat {
  readonly proposals: readonly TargetProposalWire[];
  readonly decide: (
    proposalId: string,
    field: string,
    outcome: TargetProposalOutcome,
    value?: unknown,
  ) => Promise<unknown>;
}

export interface PendingValue {
  readonly proposalId: string;
  readonly field: string;
  readonly value: unknown;
  readonly rationale: string;
  // The field moved since the assistant read it: Accept would overwrite the person's edit.
  readonly changedSince: boolean;
}

export interface FormAssist {
  readonly pending: (field: string) => PendingValue | null;
  // The fields with a pending value, in the order the assistant proposed them.
  readonly pendingFields: readonly string[];
  readonly accept: (field: string) => Promise<void>;
  readonly dismiss: (field: string) => Promise<void>;
}

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function latestAcceptedValues(
  proposals: readonly TargetProposalWire[],
): Map<string, { value: unknown; at: number }> {
  const accepted = new Map<string, { value: unknown; at: number }>();
  for (const proposal of proposals) {
    const changes = new Map(Object.entries(proposal.changes));
    for (const decision of proposal.decisions) {
      if (decision.outcome !== 'accepted') continue;
      const at = Date.parse(decision.decidedAt);
      const previous = accepted.get(decision.field);
      if (previous !== undefined && previous.at > at) continue;
      accepted.set(decision.field, {
        value: decision.value === undefined ? changes.get(decision.field) : decision.value,
        at,
      });
    }
  }
  return accepted;
}

// For each field, the newest proposal that changes it and has no decision on it.
export function pendingValues(
  proposals: readonly TargetProposalWire[],
  values: FormValues,
): Map<string, PendingValue> {
  const accepted = latestAcceptedValues(proposals);
  const current = new Map(Object.entries(values));
  const out = new Map<string, PendingValue>();
  for (const proposal of proposals) {
    const seen = new Map(Object.entries(proposal.seen));
    for (const [field, value] of Object.entries(proposal.changes)) {
      if (proposal.decisions.some((d) => d.field === field)) continue;
      out.delete(field);
      out.set(field, {
        proposalId: proposal.id,
        field,
        value,
        rationale: proposal.rationale,
        changedSince:
          !same(current.get(field), seen.get(field)) &&
          !(accepted.has(field) && same(current.get(field), accepted.get(field)?.value)),
      });
    }
  }
  return out;
}

export function useFormAssist({
  chat,
  values,
  apply,
}: {
  readonly chat: FormAssistChat | null;
  readonly values: FormValues;
  readonly apply: (changes: Record<string, unknown>) => void | Promise<void>;
}): FormAssist {
  const proposals = chat?.proposals;
  const pending = useMemo(() => pendingValues(proposals ?? [], values), [proposals, values]);

  const accept = useCallback(
    async (field: string): Promise<void> => {
      const value = pending.get(field);
      if (value === undefined || chat === null) return;
      await apply({ [field]: value.value });
      await chat.decide(value.proposalId, field, 'accepted', value.value);
    },
    [pending, chat, apply],
  );

  const dismiss = useCallback(
    async (field: string): Promise<void> => {
      const value = pending.get(field);
      if (value === undefined || chat === null) return;
      await chat.decide(value.proposalId, field, 'dismissed');
    },
    [pending, chat],
  );

  return {
    pending: (field) => pending.get(field) ?? null,
    pendingFields: [...pending.keys()],
    accept,
    dismiss,
  };
}

const FormAssistContext = createContext<FormAssist | null>(null);

export const FormAssistProvider = FormAssistContext.Provider;

// Null outside a provider: a field with no assistant renders as itself.
export function useFieldAssist(): FormAssist | null {
  return useContext(FormAssistContext);
}
