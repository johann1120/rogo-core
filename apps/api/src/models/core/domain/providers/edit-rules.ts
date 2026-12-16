// The edits to a model entry D15 refuses once agents run it
// (_plans/llm-provider-design/design.md, D15). What never changes at all (id,
// kind, wire, keyed, provider, served name) is not in the update schemas, so
// these are the three that depend on the agents. Beside them, the one rule on
// a provider's own values the schemas cannot state: which account settings its
// kind takes.
//
// Pure: the caller reads the entry and the agents and turns a reason into its
// own refusal.

import {
  EFFORT_RUNGS,
  type Effort,
  type ProviderAccount,
  type ProviderKind,
} from '@rogo/api-schemas';

import { computeAgentName } from '../../../../agent-execution/core/domain/agent-name.js';
import type { Agent } from '../../../../shared/core/domain/types.js';

import { providerKind } from './kinds.js';
import { type ModelEntryRecord, modelRefOf } from './provider.js';

// Why a family edit is refused, or null when it is allowed. An L3 review
// compares families, so a family moved under running agents could make a
// reviewer the producer's own lineage in the middle of a change request.
export function familyLockReason(
  entry: Pick<ModelEntryRecord, 'providerId' | 'servedName' | 'family'> & {
    readonly agentCount: number;
  },
  family: string | null,
): string | null {
  if (family === entry.family || entry.agentCount === 0) return null;
  const agents =
    entry.agentCount === 1 ? '1 agent runs it' : `${String(entry.agentCount)} agents run it`;
  return (
    `The family of model entry '${modelRefOf(entry)}' is fixed: ${agents}, and an L3 review ` +
    `compares families. A wrong family means a new entry: add one with the right family and ` +
    `move the agents to it.`
  );
}

// An agent the relabel would rename to a name another agent already has.
export interface RelabelClash {
  readonly agentId: string;
  readonly name: string;
  readonly twinId: string;
}

// A label is the model word of every agent on the entry (D12), so a relabel
// renames them all. Each is named again with the new label and compared with
// every agent NOT on the entry: two agents on the one entry share a label
// before and after, so a relabel cannot make or undo a clash between them.
export function relabelClashes(
  agents: readonly Agent[],
  entry: Pick<ModelEntryRecord, 'id' | 'providerId'>,
  label: string,
): RelabelClash[] {
  const others = new Map(
    agents.filter((agent) => agent.modelEntryId !== entry.id).map((a) => [a.name, a.id]),
  );
  return agents
    .filter((agent) => agent.modelEntryId === entry.id)
    .flatMap((agent) => {
      const name = computeAgentName({
        ...agent,
        modelLabel: label,
        modelProvider: entry.providerId,
      });
      const twinId = others.get(name);
      return twinId === undefined ? [] : [{ agentId: agent.id, name, twinId }];
    });
}

export function relabelRefusal(label: string, clashes: readonly RelabelClash[]): string {
  const named = clashes
    .map((c) => `agent ${c.agentId} would be '${c.name}', the name agent ${c.twinId} has`)
    .join('; ');
  return (
    `Relabelling to '${label}' would give two agents one name: ${named}. Pick another label, ` +
    `or change one of the two agents first.`
  );
}

// The rungs levels let through: empty states none, and every rung passes (D5).
function allowedRungs(levels: readonly Effort[]): readonly Effort[] {
  return levels.length === 0 ? EFFORT_RUNGS : levels;
}

// Why a levels edit is refused, or null when it is allowed: a level is not
// removed while an agent on the entry runs at it (D15), or the agent would be
// written with an effort its model does not take. Stating levels where none
// were stated removes every rung left out.
export function levelRemovalReason(
  agents: readonly Agent[],
  entry: Pick<ModelEntryRecord, 'id' | 'providerId' | 'servedName' | 'levels'>,
  levels: readonly Effort[],
): string | null {
  const kept = allowedRungs(levels);
  const removed = allowedRungs(entry.levels).filter((rung) => !kept.includes(rung));
  const inUse = removed.flatMap((rung) => {
    const users = agents.filter((a) => a.modelEntryId === entry.id && a.effort === rung);
    if (users.length === 0) return [];
    const named = users.map((a) => `agent ${a.id} '${a.name}'`).join(', ');
    return [`'${rung}' (${named})`];
  });
  if (inUse.length === 0) return null;
  return (
    `A level is not removed while an agent uses it: model entry '${modelRefOf(entry)}' would ` +
    `lose ${inUse.join('; ')}. Move those agents to another effort first.`
  );
}

// Why an account is refused for a kind, or null when the kind takes every
// field it sets (R8): a field the kind does not send would be stored and
// silently do nothing.
export function accountFieldsReason(kind: ProviderKind, account: ProviderAccount): string | null {
  const declaration = providerKind(kind);
  const taken: readonly string[] = declaration.accountFields;
  const set = Object.entries(account).flatMap(([field, value]) =>
    value === undefined ? [] : [field],
  );
  const refused = set.filter((field) => !taken.includes(field));
  if (refused.length === 0) return null;
  const takes = taken.length === 0 ? 'takes no account settings' : `takes only ${taken.join(', ')}`;
  const fields = refused.map((field) => `'${field}'`).join(', ');
  return `Provider kind '${kind}' (${declaration.displayName}) ${takes}: ${fields} cannot be set on it.`;
}
