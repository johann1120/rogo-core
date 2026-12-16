'use client';

import type { Agent, Effort, HarnessCapabilitiesDto } from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { effortsFor, effortWord } from '@/agent-execution/lib/agents';
import { Select } from '@/shared/components/ui/select';

import { setAgentEffortAction } from './actions';

// Effort, editable in place on the roster. The one attribute of an existing
// agent that can change without the row becoming a DIFFERENT agent: harness,
// model and mode are which agent this is, effort is how hard it thinks.
//
// Saving renames the row, because the name is computed from the attributes
// (`claude-session-system-sonnet-5` → `claude-session-system-sonnet-5-high`). If those new
// attributes are a sibling row's, the API 409s and the reason is rendered here
// rather than swallowed.
//
// The options come from what the agent's own harness DECLARES it can express —
// `low` … `max` for Claude Code, all seven for dsh — never a list restated
// here, narrowed for an agent on a model entry to the levels that entry takes
// (llm-provider-design D5; an entry that states none takes every rung). There
// is no "default" entry: a model agent always names an effort, and the word
// only ever meant "we are not telling you what this does". An effort the
// agent already has outside that set (written before its entry stated levels)
// is still shown, as what it is, rather than the picker claiming another.
export function EffortCell({
  agent,
  harnesses,
  levels,
}: {
  readonly agent: Pick<Agent, 'id' | 'harness' | 'model' | 'effort'>;
  readonly harnesses: readonly HarnessCapabilitiesDto[];
  /** The levels of the agent's model entry; absent for an agent with none (Claude). */
  readonly levels?: readonly Effort[] | undefined;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An agent that runs no model has no effort to have — not "default", which
  // would claim it thinks at all.
  if (agent.harness === 'none' || agent.model === null) {
    return <span className="text-muted-foreground">—</span>;
  }

  const efforts = effortsFor(harnesses.find((h) => h.id === agent.harness)?.efforts ?? [], levels);
  const outside = agent.effort !== null && !efforts.includes(agent.effort) ? agent.effort : null;

  async function handleChange(next: string): Promise<void> {
    setSaving(true);
    setError(null);
    let result: { error: string | null };
    try {
      result = await setAgentEffortAction(agent.id, next);
    } catch (error_) {
      setSaving(false);
      throw error_;
    }
    setSaving(false);
    if (result.error !== null) {
      setError(result.error);
      return;
    }
    router.refresh();
  }

  return (
    <span className="flex flex-col gap-1">
      <Select
        aria-label={`Effort for ${agent.id}`}
        value={agent.effort ?? ''}
        disabled={saving}
        onChange={(event) => void handleChange(event.target.value)}
      >
        {outside === null ? null : (
          <option value={outside}>{effortWord(outside)} (the model does not take it)</option>
        )}
        {efforts.map((e) => (
          <option key={e} value={e}>
            {effortWord(e)}
          </option>
        ))}
      </Select>
      {error !== null && <span className="text-destructive">{error}</span>}
    </span>
  );
}
