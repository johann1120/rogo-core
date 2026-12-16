// What an agent row's computed name needs beside its own columns: the provider
// and label of the model entry it runs (_plans/llm-provider-design/design.md,
// D12). Every read that names an agent — the roster, the CR snapshot, the
// pipeline facts — joins it the same way, or one agent would be called two
// things. A row with no entry is named from its model id.
export interface AgentEntryLabel {
  readonly providerId: string;
  readonly label: string;
  readonly servedName?: string;
  readonly disabledAt?: Date | null;
  readonly provider?: { readonly disabledAt: Date | null };
}

// `include: { modelEntry: AGENT_ENTRY_SELECT }`, or the same under `select`.
// The disabled states come along so a read can say why an agent cannot run.
export const AGENT_ENTRY_SELECT = {
  select: {
    providerId: true,
    label: true,
    servedName: true,
    disabledAt: true,
    provider: { select: { disabledAt: true } },
  },
} as const;

// Why an agent on this entry cannot run now — its provider or its entry is
// disabled (D15) — or null.
export function disabledReasonOf(entry: AgentEntryLabel | null | undefined): string | null {
  if (entry == null) return null;
  if (entry.provider?.disabledAt != null) return `provider '${entry.providerId}' is disabled`;
  if (entry.disabledAt != null) {
    return `model entry '${entry.providerId}/${entry.servedName ?? entry.label}' is disabled`;
  }
  return null;
}

// The two name attributes `computeAgentName` takes beside the row's own: the
// entry's label and provider, or nothing for a row with no entry.
export function nameAttributes(row: { readonly modelEntry?: AgentEntryLabel | null }): {
  modelLabel: string | null;
  modelProvider: string | null;
} {
  return {
    modelLabel: row.modelEntry?.label ?? null,
    modelProvider: row.modelEntry?.providerId ?? null,
  };
}
