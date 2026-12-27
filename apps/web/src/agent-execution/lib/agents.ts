import type {
  Effort,
  ExecutionProfileDto,
  HarnessCapabilitiesDto,
  SubscriptionLink,
} from '@rogo/api-schemas';

// Operator-words vocabulary for "who works a step, on what" — shared by the
// Activities page and the Agents roster (admin-ui-execution-and-defaults
// Phase 1). `worksAs` says who; `runLine` gives the run's fields as separate
// cell values. No name is computed here: the api is the one place an agent's
// name and its model's word are made (llm-provider-design D12), and the web
// shows what it returns.

export interface WorksAs {
  label: string;
  hint: string;
}

// What picking an agent actually MEANS for the step (_plans/vscode-producer-
// steps.md Phase 4, moved here from the old AssignmentTable — D2). The type
// says WHO the agent is; for a `model` the profile's MODE says how it runs.
// Never read the mode off the type string.
export function worksAs(agentType?: string, mode?: ExecutionProfileDto['mode']): WorksAs {
  switch (agentType) {
    case 'human': {
      return { label: 'A person', hint: 'resolves the activity in the Rogo UI' };
    }
    case 'system': {
      return { label: 'Rogo', hint: 'deterministic, no model' };
    }
    case 'null': {
      return { label: 'Nobody', hint: 'auto-approves — the activity is inert' };
    }
    case undefined: {
      return { label: '—', hint: 'no agent assigned; the activity cannot run' };
    }
    default: {
      return worksModelAs(mode);
    }
  }
}

function worksModelAs(mode: ExecutionProfileDto['mode'] | undefined): WorksAs {
  switch (mode) {
    case 'auto_session': {
      return {
        label: 'A person',
        hint: 'in a Rogo session that starts on its own; the activity parks until they submit',
      };
    }
    case 'user_session': {
      return {
        label: 'A person',
        hint: 'in their own editor; the activity parks until they commit',
      };
    }
    case 'headless': {
      return { label: 'Rogo', hint: 'runs the agent headless' };
    }
    default: {
      return { label: '—', hint: 'the profile names no mode; the activity cannot run' };
    }
  }
}

// The harness/model/mode/effort fields, shared by `Agent` and
// `ExecutionProfileDto` (admin-ui-execution-and-defaults Phase 10 — an agent
// row IS its own profile now), so `runLine` works on either.
export interface ProfileFields {
  harness: ExecutionProfileDto['harness'];
  model: string | null;
  // The word the api names the agent's model with — its model entry's label,
  // else the id itself (llm-provider-design D12). The `Agent`
  // DTO carries it; a catalog `ExecutionProfileDto` does not.
  modelLabel?: string | null | undefined;
  mode: ExecutionProfileDto['mode'];
  effort: ExecutionProfileDto['effort'];
  fast?: boolean | undefined;
}

// The run's parts, as separate cell values for `RunLine.tsx` — harness,
// session kind, model, effort, in the order the api's name puts them.
export interface RunLine {
  harness: string | null;
  sessionKind: string | null;
  // Always populated — "no model" is itself the answer, never a dash.
  model: string;
  // Null ONLY for the agents that run no model at all, which have no effort to
  // have. Every model agent names one, so this cell is never blank.
  effort: string | null;
}

export function runLine(profile?: ProfileFields | null): RunLine {
  if (!profile || profile.harness === 'none' || profile.model === null) {
    return { harness: null, sessionKind: null, model: 'no model', effort: null };
  }
  return {
    harness: profile.harness === 'claude_code' ? 'claude' : profile.harness,
    sessionKind: sessionKind(profile.mode),
    // The api's word for the model, never one derived here (D12): the entry's
    // label, else the model id as the row carries it.
    model: profile.modelLabel ?? profile.model,
    effort: profile.fast === true ? `${profile.effort ?? ''} fast`.trim() : profile.effort,
  };
}

// `headless`, or `session-{who starts it}` — the mode says WHO STARTS the
// session (Rogo hosts an `auto_session`, the person opens a `user_session`),
// and the create form offers it as the session kind.
export function sessionKind(mode: ProfileFields['mode']): string {
  if (mode === 'headless') return 'headless';
  if (mode === 'auto_session') return 'session-system';
  if (mode === 'user_session') return 'session-human';
  return 'session';
}

// An effort as a picker offers it. `none` turns reasoning off, which the bare
// word does not say (llm-provider-design D5); every other rung is its own word.
export function effortWord(effort: string): string {
  return effort === 'none' ? 'none (reasoning off)' : effort;
}

// The efforts an agent may have (llm-provider-design D5): what its harness
// DECLARES it can express — `low` … `max` for Claude Code, all seven for dsh —
// narrowed, for an agent on a model entry, to the levels that entry takes. An
// entry that states no level takes every rung; an agent with no entry (Claude)
// keeps the harness's list.
export function effortsFor(
  harnessEfforts: readonly Effort[],
  entryLevels?: readonly Effort[],
): Effort[] {
  if (entryLevels === undefined || entryLevels.length === 0) return [...harnessEfforts];
  return harnessEfforts.filter((effort) => entryLevels.includes(effort));
}

// A USD ceiling per run (llm-provider-design D9, R44) as a form types it:
// blank is none; anything else must be a positive number.
export type BudgetRead =
  | { readonly ok: true; readonly usd: number | null }
  | { readonly ok: false; readonly problem: string };

export function readBudget(text: string): BudgetRead {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, usd: null };
  const usd = Number(trimmed);
  return Number.isFinite(usd) && usd > 0
    ? { ok: true, usd }
    : { ok: false, problem: 'A positive number of USD, or empty for none.' };
}

// The roster's words for an agent's ceiling — `≤ 5 USD per run` — or null for none.
export function budgetWords(usd: number | null): string | null {
  return usd === null ? null : `≤ ${String(usd)} USD per run`;
}

// The roster's words for an agent's turn cap (_plans/agent-run-caps-as-settings.md, 3.3) —
// `≤ 1000 model turns`, `≤ 1000 tool calls` — in the unit its setting counts, or null for none.
// The unit is the key's: `…maxToolCalls` counts tool calls, `…maxTurns` model turns.
export function turnCapWords(maxTurns: number | null, setting: string | null): string | null {
  if (maxTurns === null || setting === null) return null;
  const unit = setting.endsWith('maxToolCalls') ? 'tool calls' : 'model turns';
  return `≤ ${String(maxTurns)} ${unit}`;
}

export type FastUse = 'main' | 'fallback' | 'none';

export function fastUse(
  harness: string,
  links: readonly SubscriptionLink[],
  profiles: readonly ExecutionProfileDto[],
  harnesses: readonly HarnessCapabilitiesDto[],
): FastUse {
  const takesFast = (id: string | undefined) => harnesses.find((h) => h.id === id)?.fast === true;
  if (takesFast(harness)) return 'main';
  const onLink = links.some((link) =>
    takesFast(profiles.find((profile) => profile.id === link.profile)?.harness),
  );
  return onLink ? 'fallback' : 'none';
}
